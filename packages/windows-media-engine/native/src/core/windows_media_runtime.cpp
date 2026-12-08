#include "core/windows_media_runtime.hpp"
#include "audio/livekit_screen_audio_session.hpp"
#include "capture/wgc_monitor_capture.hpp"

namespace syrnike::windows_media {
namespace {
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
bool sameAudio(const std::optional<audio::ScreenAudioIntent>& left,
               const std::optional<audio::ScreenAudioIntent>& right) {
  if (!left || !right) return !left && !right;
  return left->mode == right->mode && left->room_generation == right->room_generation &&
      left->bitrate == right->bitrate && left->target == right->target;
}
EngineFailure audioFailure(const audio::ScreenAudioFailure& failure) {
  using Code = audio::ScreenAudioFailureCode;
  const char* code = "screen_audio_failed";
  switch (failure.code) {
    case Code::unsupported: code = "screen_audio_unsupported"; break;
    case Code::invalid_target: code = "screen_audio_invalid_target"; break;
    case Code::target_exited: code = "screen_audio_target_exited"; break;
    case Code::activation_failed: code = "screen_audio_activation_failed"; break;
    case Code::activation_timeout: code = "screen_audio_activation_timeout"; break;
    case Code::device_lost: code = "screen_audio_device_lost"; break;
    case Code::format_unavailable: code = "screen_audio_format_unavailable"; break;
    case Code::capture_failed: code = "screen_audio_capture_failed"; break;
    case Code::stop_timeout: code = "screen_audio_stop_timeout"; break;
    case Code::invalid_state: code = "screen_audio_invalid_state"; break;
    case Code::publication_failed: code = "screen_audio_publication_failed"; break;
    case Code::publication_timeout: code = "screen_audio_publication_timeout"; break;
    case Code::cancelled: code = "screen_audio_cancelled"; break;
  }
  return {code, "Screen audio could not complete the requested operation", "screenAudio",
          !failure.utility_retirement_required};
}
}  // namespace

WindowsMediaRuntime::WindowsMediaRuntime()
    : audio_(std::make_shared<audio::RemoteAudioPlayout>(catalog_.registry())),
      video_(std::make_shared<video::RemoteVideoOwner>()),
      observer_(std::make_shared<ProductRoomObserver>(audio_, video_)),
      transport_(std::make_shared<LiveKitRoomTransport>(observer_, observer_->networkSampler())),
      microphone_(catalog_.registry(), transport_),
      camera_(transport_, thumbnail_admission_), screen_(transport_, thumbnail_admission_),
      thumbnails_(screen_, thumbnail_admission_),
      screen_audio_([transport = transport_] {
        return std::make_unique<audio::LiveKitScreenAudioSession>(transport);
      }), frames_(camera_, screen_, *video_) {
  // Leave room for camera preview and one bounded thumbnail job inside the
  // shared 8 MiB optional partition. This never changes the published preset.
  (void)screen::LocalScreenPreview::processPreview().configureSize(960, 540);
  snapshot_.stopped = false;
  worker_ = std::thread([this] { run(); });
}
WindowsMediaRuntime::~WindowsMediaRuntime() {
  beginStop();
  {
    std::unique_lock lock(mutex_);
    if (!changed_.wait_for(lock, kShutdownDeadline, [&] { return done_; })) std::terminate();
  }
  if (worker_.joinable()) worker_.join();
}
void WindowsMediaRuntime::apply(const EngineDesiredState& desired, std::optional<std::uint64_t> room) {
  std::lock_guard lock(mutex_);
  if (stopping_ || desired.revision < desired_.revision || (desired == desired_ && room == room_generation_)) return;
  // Deliver every revocation before replacing the slot, including off/on that
  // coalesces before the coordinator wakes. Publication actors fence commits.
  if (desired.camera.state == CameraIntentState::on || desired.screen.state == ScreenIntentState::on)
    thumbnail_admission_.requestPublication();
  microphone_.apply(desired.revision, desired.microphone, room, device_revision_, audio_->snapshot().echo);
  audio_->apply(desired.revision, desired.output, room.has_value(), device_revision_);
  camera_.apply(desired.revision, desired.camera, room);
  screen_.apply(desired.revision, desired.screen, room);
  video_->apply(desired.revision, desired.remote_video_demand, room.has_value());
  audio_->setScreenDemand(desired.remote_video_demand);
  frames_.apply(desired, room.has_value());
  if (room != room_generation_ || desired.screen.state == ScreenIntentState::off ||
      desired.screen.audio_mode == ScreenIntentAudioMode::none ||
      desired.screen.source_id != desired_.screen.source_id ||
      desired.screen.audio_mode != desired_.screen.audio_mode ||
      desired.screen.audio_bitrate != desired_.screen.audio_bitrate) {
    screen_audio_.applyDesired(++audio_revision_, {});
    audio_intent_.reset();
  }
  desired_ = desired;
  room_generation_ = room;
  snapshot_.publications_stopped = false;
  changed_.notify_one();
}
void WindowsMediaRuntime::beginStop() {
  std::lock_guard lock(mutex_);
  if (stopping_) return;
  stopping_ = true;
  snapshot_.publications_stopped = false;
  frames_.beginStop();
  thumbnails_.beginStop();
  microphone_.beginStop();
  camera_.beginStop();
  screen_.beginStop();
  screen_audio_.beginStop();
  audio_->beginStop();
  video_->beginStop();
  changed_.notify_all();
}
MediaRuntimeSnapshot WindowsMediaRuntime::snapshot() const {
  std::lock_guard lock(mutex_);
  return snapshot_;
}
void WindowsMediaRuntime::updateScreenAudio(const screen::ScreenOwnerSnapshot& screen) {
  // Preview and renderer revisions do not revoke process audio. Wait for the
  // screen owner to resolve the current revision instead of treating its older
  // snapshot as a missing target. Actual source/Room revocations happen in apply.
  if (room_generation_ && desired_.screen.state == ScreenIntentState::on &&
      desired_.screen.audio_mode == ScreenIntentAudioMode::process &&
      screen.path.revision != desired_.revision) return;
  std::optional<audio::ScreenAudioIntent> next;
  audio_target_failure_.reset();
  if (room_generation_ && desired_.screen.state == ScreenIntentState::on &&
      desired_.screen.audio_mode != ScreenIntentAudioMode::none) {
    std::shared_ptr<audio::AudioProcessIdentity> target;
    const bool system = desired_.screen.audio_mode == ScreenIntentAudioMode::system;
    if (system) {
      target = client_process_;
      if (!target) audio_target_failure_ = EngineFailure{"screen_audio_invalid_target",
          "Client process identity is unavailable", "screenAudio", false};
    } else if (screen.path.revision == desired_.revision) {
      // Preserve audio for a healthy video rollback; otherwise use the resolved
      // requested source even when capture or publication failed.
      const auto& source = screen.path.state == MediaPathState::Running && screen.selected_source
          ? screen.selected_source : screen.desired_source;
      if (source) target = source->audio_target;
      if (!target && screen.path.state != MediaPathState::Starting) {
        audio_target_failure_ = screen.audio_target_failure.value_or(EngineFailure{
            "screen_audio_invalid_target", "Process audio requires an available window source", "screenAudio", true});
      }
    }
    if (target) next = audio::ScreenAudioIntent{
        system ? audio::ScreenAudioMode::system_exclude_client : audio::ScreenAudioMode::include_process_tree,
        std::move(target), *room_generation_, static_cast<std::uint32_t>(desired_.screen.audio_bitrate)};
  }
  if (!sameAudio(next, audio_intent_) || audio_retry_revision_ != desired_.screen.audio_retry_revision) {
    screen_audio_.applyDesired(++audio_revision_, next);
    audio_intent_ = std::move(next);
    audio_retry_revision_ = desired_.screen.audio_retry_revision;
  }
}
void WindowsMediaRuntime::run() noexcept {
  try {
    client_process_ = audio::AudioProcessIdentity::parent();
    std::shared_ptr<audio::EchoReferencePort> echo;
    for (;;) {
      std::unique_lock lock(mutex_);
      changed_.wait_for(lock, 10ms);
      if (stopping_) break;
      const auto devices = catalog_.snapshot();
      const auto output = audio_->snapshot();
      if (device_revision_ != devices.revision || echo != output.echo) {
        device_revision_ = devices.revision;
        echo = output.echo;
        microphone_.apply(desired_.revision, desired_.microphone, room_generation_, device_revision_, echo);
        audio_->apply(desired_.revision, desired_.output, room_generation_.has_value(), device_revision_);
      }
      const auto microphone = microphone_.snapshot();
      const auto camera = camera_.snapshot();
      const auto screen = screen_.snapshot();
      if (desired_.screen.state == ScreenIntentState::on) {
        const auto& pipeline = screen.pipeline;
        snapshot_.screen_video_metrics = std::array<DiagnosticMetric, 16>{{
            {"quality_warning", pipeline.quality_warning ? 1.0 : 0.0},
            {"decision_reason", static_cast<double>(pipeline.decision_reason)},
            {"keyframes", static_cast<double>(pipeline.encoder.keyframes)},
            {"last_keyframe_bytes", static_cast<double>(pipeline.encoder.last_keyframe_bytes)},
            {"bitrate_updates", static_cast<double>(pipeline.bitrate_updates)},
            {"capture_frames", static_cast<double>(pipeline.capture_frames)},
            {"converted", static_cast<double>(pipeline.converter.converted)},
            {"encoder_submitted", static_cast<double>(pipeline.encoder.submitted)},
            {"encoder_encoded", static_cast<double>(pipeline.encoder.encoded)},
            {"capture_age_last_us", static_cast<double>(pipeline.capture_age_last_us)},
            {"publish_age_last_us", static_cast<double>(pipeline.publish_age_last_us)},
            {"available_outgoing_bitrate", static_cast<double>(
                pipeline.network.available_outgoing_bitrate.value_or(0))},
            {"network_backpressure_drops", static_cast<double>(pipeline.network_backpressure_drops)},
            {"conversion_drops", static_cast<double>(pipeline.conversion_drops)},
            {"encoder_rejections", static_cast<double>(pipeline.encoder_rejections)},
            {"sender_superseded", static_cast<double>(pipeline.sender.superseded)},
        }};
        // Bitrate control: confirmed and commanded encoder rate, what WebRTC
        // allows, the local-pressure cap (0: none), pacer queueing and the
        // capture rate admitted below the preset floor.
        const auto preset_fps = pipeline.current_profile < screen::kAdaptiveScreenProfiles.size()
            ? screen::kAdaptiveScreenProfiles[pipeline.current_profile].fps : 0U;
        snapshot_.screen_bitrate_metrics = std::array<DiagnosticMetric, 8>{{
            {"applied_bitrate", static_cast<double>(pipeline.bitrate.applied_bitrate)},
            {"target_bitrate", static_cast<double>(pipeline.target_bitrate)},
            {"network_target_bitrate", static_cast<double>(pipeline.network_target_bitrate)},
            {"local_ceiling_bitrate", static_cast<double>(pipeline.local_ceiling_bitrate)},
            {"sender_bitrate_allocation", static_cast<double>(
                pipeline.network.sender_bitrate_allocation.value_or(0))},
            {"packet_send_delay_us", static_cast<double>(
                pipeline.network.packet_send_delay_us.value_or(0))},
            {"bitrate_update_outcome", static_cast<double>(pipeline.bitrate.outcome)},
            {"admitted_fps", static_cast<double>(
                pipeline.admitted_fps ? pipeline.admitted_fps : preset_fps)},
        }};
        snapshot_.screen_load_metrics = std::array<DiagnosticMetric, 6>{{
            {"load_level", static_cast<double>(pipeline.load_level)},
            {"mmcss_registered", pipeline.scheduling.mmcss_registered ? 1.0 : 0.0},
            // -1: no class applied (not boosted, or refused by Windows).
            {"gpu_process_priority", pipeline.scheduling.gpu_process_priority
                ? static_cast<double>(*pipeline.scheduling.gpu_process_priority) : -1.0},
            {"stale_encoded_drops", static_cast<double>(pipeline.stale_encoded_drops)},
            {"dependent_encoded_drops", static_cast<double>(pipeline.dependent_encoded_drops)},
            {"encoder_recoveries", static_cast<double>(pipeline.encoder_recoveries)},
        }};
        // Backend 0: none, 1: DXGI, 2: WGC. Last failure: CaptureFailureKind
        // plus one, 0: none. Borderless: 0 not asked, 1 granted, 2 refused,
        // 3 unsupported (Windows 10).
        const auto& backend = screen.capture;
        snapshot_.screen_capture_metrics = std::array<DiagnosticMetric, 5>{{
            {"capture_backend", !backend.backend ? 0.0
                : *backend.backend == capture::CaptureBackendKind::dxgi ? 1.0 : 2.0},
            {"capture_backend_switches", static_cast<double>(backend.switches)},
            {"capture_backend_attempts", static_cast<double>(backend.attempts)},
            {"capture_last_failure", backend.last_failure
                ? static_cast<double>(*backend.last_failure) + 1.0 : 0.0},
            {"borderless_capture", static_cast<double>(capture::borderlessCaptureStatus())},
        }};
      } else {
        snapshot_.screen_video_metrics.reset();
        snapshot_.screen_bitrate_metrics.reset();
        snapshot_.screen_load_metrics.reset();
        snapshot_.screen_capture_metrics.reset();
      }
      if (desired_.camera.state == CameraIntentState::off && desired_.screen.state == ScreenIntentState::off &&
          camera.stopped && screen.stopped) thumbnail_admission_.publicationDrained();
      const auto video = video_->snapshot();
      const auto network = transport_->networkSampler()->inboundSnapshot();
      const auto transport_network = transport_->networkSampler()->transportSnapshot();
      if (room_generation_ && transport_network) snapshot_.transport_network_metrics = transport_network;
      else snapshot_.transport_network_metrics.reset();
      if (room_generation_ && network) {
        snapshot_.remote_microphone_network_metrics = network->microphone;
        snapshot_.remote_screen_audio_network_metrics = network->screen_audio;
        snapshot_.remote_video_network_metrics = network->video;
      } else {
        snapshot_.remote_microphone_network_metrics.reset();
        snapshot_.remote_screen_audio_network_metrics.reset();
        snapshot_.remote_video_network_metrics.reset();
      }
      if (!desired_.remote_video_demand.empty()) {
        snapshot_.remote_video_metrics = video.metrics;
        snapshot_.remote_video_lifecycle_metrics = video.lifecycle_metrics;
      } else {
        snapshot_.remote_video_metrics.reset();
        snapshot_.remote_video_lifecycle_metrics.reset();
      }
      updateScreenAudio(screen);
      const auto audio = screen_audio_.stats();
      if (audio.failure && audio.failure->utility_retirement_required)
        snapshot_.failure = EngineFailure{"screen_audio_requires_restart",
            "Screen audio SDK work exceeded its completion deadline", "screenAudio", true};
      if (audio.state == audio::ScreenAudioState::running || audio.state == audio::ScreenAudioState::failed) {
        const auto& metrics = audio.session;
        snapshot_.screen_audio_metrics = std::array<DiagnosticMetric, 15>{{
            {"captured", static_cast<double>(metrics.captured)},
            {"submitted", static_cast<double>(metrics.submitted)},
            {"silent", static_cast<double>(metrics.silent_packets)},
            {"invalid_timestamps", static_cast<double>(metrics.invalid_timestamps)},
            {"stale", static_cast<double>(metrics.stale_packets)},
            {"superseded", static_cast<double>(metrics.superseded_packets)},
            {"queue_depth", static_cast<double>(metrics.queue_depth)},
            {"maximum_submit_age_us", static_cast<double>(metrics.maximum_submit_age_us)},
            {"peak_sample", static_cast<double>(metrics.peak_sample)},
            {"client_process_id", static_cast<double>(client_process_ ? client_process_->pid() : 0)},
            {"producer_process_id", static_cast<double>(GetCurrentProcessId())},
            {"maximum_callback_wait_us", static_cast<double>(metrics.maximum_callback_wait_us)},
            {"silence_filled", static_cast<double>(metrics.silence_filled)},
            // Last capture failure (code plus one, 0: none) and how often a
            // lost or stalled loopback was restarted without user action.
            {"last_failure_code", audio.last_failure
                ? static_cast<double>(audio.last_failure->code) + 1.0 : 0.0},
            {"recoveries", static_cast<double>(audio.recoveries)},
        }};
      } else snapshot_.screen_audio_metrics.reset();
      const bool wants_audio = desired_.screen.state == ScreenIntentState::on &&
          desired_.screen.audio_mode != ScreenIntentAudioMode::none;
      MediaPathSnapshot audio_path{desired_.revision, !wants_audio ? MediaPathState::Off :
          audio_target_failure_ ? MediaPathState::Failed :
          audio.state == audio::ScreenAudioState::running ? MediaPathState::Running :
          audio.state == audio::ScreenAudioState::failed ? MediaPathState::Failed : MediaPathState::Starting};
      if (wants_audio) {
        audio_path.failure = audio_target_failure_;
        if (!audio_path.failure && audio.state == audio::ScreenAudioState::failed && audio.failure)
          audio_path.failure = audioFailure(*audio.failure);
      }
      if (desired_.camera.state == CameraIntentState::on) {
        snapshot_.camera_metrics = std::array<DiagnosticMetric, 15>{{
          {"capture_frames", static_cast<double>(camera.pipeline.capture.frames)},
          {"capture_stale", static_cast<double>(camera.pipeline.capture.stale)},
          {"capture_failure", static_cast<double>(camera.pipeline.capture.failure)},
          {"forwarded", static_cast<double>(camera.pipeline.forwarded)},
          {"preview_accepted", static_cast<double>(camera.pipeline.preview.accepted)},
          {"preview_submitted", static_cast<double>(camera.preview.submitted)},
          {"preview_delivered", static_cast<double>(camera.preview.delivered)},
          {"preview_dropped", static_cast<double>(camera.preview.dropped)},
          {"preview_outstanding", static_cast<double>(camera.preview.outstanding)},
          {"preview_quarantined", static_cast<double>(camera.preview.quarantined)},
          {"preview_failure", static_cast<double>(camera.preview.failure)},
          {"publication_submitted", static_cast<double>(camera.publication.submitted)},
          {"publication_failure", static_cast<double>(camera.publication.failure)},
          // The failed open is otherwise visible only as camera_input_failed.
          {"open_failure", static_cast<double>(camera.pipeline.failure)},
          {"open_platform_error", static_cast<double>(camera.pipeline.open_platform_error)},
        }};
      } else snapshot_.camera_metrics.reset();
      if (desired_.microphone.state != MicrophoneIntentState::off) {
        const auto& capture = microphone.pipeline.capture;
        // A failed switch candidate explains the failure first; otherwise it is
        // the running capture that stopped (for example a removed device).
        const bool candidate_failed = microphone.pipeline.candidate_failure != audio::MicrophoneCaptureFailure::none;
        const auto capture_failure = candidate_failed ? microphone.pipeline.candidate_failure : capture.failure;
        const auto capture_platform_result =
            candidate_failed ? microphone.pipeline.candidate_platform_result : capture.platform_result;
        snapshot_.microphone_metrics = std::array<DiagnosticMetric, 15>{{
          {"capture_frames", static_cast<double>(capture.frames)},
          {"dsp_frames", static_cast<double>(microphone.pipeline.output_frames)},
          {"dsp_stale", static_cast<double>(microphone.pipeline.stale_frames)},
          {"capture_state", static_cast<double>(capture.state)},
          {"capture_failure", static_cast<double>(capture_failure)},
          {"capture_platform_result", static_cast<double>(static_cast<std::uint32_t>(capture_platform_result))},
          {"raw_processing", capture.raw_processing ? 1.0 : 0.0},
          {"mmcss_registered", capture.mmcss_registered ? 1.0 : 0.0},
          {"published", microphone.sender.published ? 1.0 : 0.0},
          {"submitted", static_cast<double>(microphone.sender.submitted)},
          {"failure", static_cast<double>(microphone.sender.failure)},
          {"rejected_stale", static_cast<double>(microphone.sender.rejected_stale)},
          {"maximum_frame_age_us", static_cast<double>(microphone.sender.maximum_frame_age_us)},
          {"maximum_callback_wait_us", static_cast<double>(microphone.sender.maximum_callback_wait_us)},
          {"pending_frames", static_cast<double>(microphone.sender.pending_frames)},
        }};
      } else snapshot_.microphone_metrics.reset();
      if (microphone.monitor) {
        const auto& monitor = *microphone.monitor;
        snapshot_.microphone_monitor_metrics = std::array<DiagnosticMetric, 6>{{
          {"device_open", monitor.device_open ? 1.0 : 0.0},
          {"device_opens", static_cast<double>(monitor.device_opens)},
          {"device_platform_result", static_cast<double>(static_cast<std::uint32_t>(monitor.device_platform_result))},
          {"rendered_frames", static_cast<double>(monitor.rendered_frames)},
          {"silent_frames", static_cast<double>(monitor.silent_frames)},
          {"dropped_frames", static_cast<double>(monitor.dropped_frames)},
        }};
      } else snapshot_.microphone_monitor_metrics.reset();
      if (desired_.output.state == OutputIntentState::on && room_generation_) {
        const auto& audio_stats = output.stats;
        snapshot_.remote_audio_ingress_metrics = std::array<DiagnosticMetric, 14>{{
          {"decoded", static_cast<double>(audio_stats.decoded)},
          {"sdk_dropped", static_cast<double>(audio_stats.sdk_dropped)},
          {"sdk_stale", static_cast<double>(audio_stats.sdk_stale)},
          {"sdk_discontinuities", static_cast<double>(audio_stats.sdk_discontinuities)},
          {"jitter_underruns", static_cast<double>(audio_stats.jitter_underruns)},
          {"jitter_overruns", static_cast<double>(audio_stats.jitter_overruns)},
          {"jitter_trimmed", static_cast<double>(audio_stats.jitter_trimmed)},
          {"reading", static_cast<double>(audio_stats.reading)},
          {"sdk_dropped_microphone", static_cast<double>(audio_stats.sdk_dropped_microphone)},
          {"sdk_dropped_screen_audio", static_cast<double>(audio_stats.sdk_dropped_screen_audio)},
          {"sdk_discontinuities_microphone", static_cast<double>(audio_stats.sdk_discontinuities_microphone)},
          {"sdk_discontinuities_screen_audio", static_cast<double>(audio_stats.sdk_discontinuities_screen_audio)},
          {"jitter_underruns_microphone", static_cast<double>(audio_stats.jitter_underruns_microphone)},
          {"jitter_underruns_screen_audio", static_cast<double>(audio_stats.jitter_underruns_screen_audio)},
        }};
        snapshot_.remote_audio_output_metrics = std::array<DiagnosticMetric, 7>{{
          {"rendered_frames", static_cast<double>(audio_stats.rendered_frames)},
          {"device_starved", static_cast<double>(audio_stats.device_starved)},
          {"late_wakes", static_cast<double>(audio_stats.late_wakes)},
          {"device_opens", static_cast<double>(audio_stats.device_opens)},
          {"latency_ms", static_cast<double>(audio_stats.latency_ms)},
          {"device_open", audio_stats.device_open ? 1.0 : 0.0},
          {"device_platform_result", static_cast<double>(static_cast<std::uint32_t>(audio_stats.device_platform_result))},
        }};
      } else {
        snapshot_.remote_audio_ingress_metrics.reset();
        snapshot_.remote_audio_output_metrics.reset();
      }
      snapshot_.paths = {microphone.path, camera.path, screen.path, output.path,
                         audio_path, screen.preview_path, camera.preview_path, video.path};
      const bool audio_stopped = !audio_intent_ &&
          (audio.state == audio::ScreenAudioState::idle || audio.state == audio::ScreenAudioState::stopped) &&
          audio.desired_revision == audio_revision_;
      snapshot_.publications_stopped = microphone.publication_stopped && camera.publication_stopped &&
          screen.publication_stopped && audio_stopped;
    }
  } catch (...) {
    // A broken coordinator cannot acknowledge publication teardown or accept
    // further intent. The supervised utility process contains this fatal fault.
    std::terminate();
  }
  microphone_.stop();
  thumbnails_.stop();
  camera_.stop();
  screen_.stop();
  if (!screen_audio_.stop(Clock::now() + kShutdownDeadline)) std::terminate();
  audio_->stop();
  video_->stop();
  frames_.stop();
  {
    std::lock_guard lock(mutex_);
    snapshot_ = {};
    for (auto& path : snapshot_.paths) path.revision = desired_.revision;
    done_ = true;
  }
  changed_.notify_all();
}
}  // namespace syrnike::windows_media
