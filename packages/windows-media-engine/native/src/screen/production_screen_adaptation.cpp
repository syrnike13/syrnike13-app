#include "screen/production_screen_pipeline.hpp"

#include <algorithm>
#include <stdexcept>

namespace syrnike::windows_media::screen {
namespace {
std::uint64_t monotonicMs() noexcept {
  return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                        std::chrono::steady_clock::now().time_since_epoch())
                                        .count());
}
std::uint64_t delta(std::uint64_t current, std::uint64_t previous) noexcept {
  return current >= previous ? current - previous : 0;
}
}  // namespace

bool ProductionScreenPipeline::enableAdaptiveQuality(std::uint32_t supported_profiles,
                                                     std::size_t selected_preset) {
  std::scoped_lock lock(mutex_);
  if (state_ != ProductionScreenPipelineState::idle ||
      selected_preset >= kAdaptiveScreenProfiles.size())
    return false;
  std::optional<std::size_t> initial;
  for (std::size_t i = 0; i < kAdaptiveScreenProfiles.size(); ++i) {
    const auto& p = kAdaptiveScreenProfiles[i];
    if (p.width == profile_.width && p.height == profile_.height &&
        p.fps == profile_.frames_per_second && p.target_bitrate == profile_.bitrate)
      initial = i;
  }
  if (!initial || *initial != selected_preset || (supported_profiles & (1U << *initial)) == 0)
    return false;
  supported_profiles_ = supported_profiles;
  selected_preset_ = selected_preset;
  stats_.adaptive_enabled = true;
  stats_.current_profile = *initial;
  stats_.desired_revision = 1;
  attempt_revision_ = 1;
  return true;
}

bool ProductionScreenPipeline::setSelectedPreset(std::uint64_t revision,
                                                 std::size_t selected_preset) noexcept {
  std::scoped_lock lock(mutex_);
  if (!stats_.adaptive_enabled || revision <= stats_.desired_revision ||
      selected_preset >= kAdaptiveScreenProfiles.size() ||
      (supported_profiles_ & (1U << selected_preset)) == 0 || stop_requested_ ||
      state_ == ProductionScreenPipelineState::failed ||
      state_ == ProductionScreenPipelineState::stopped)
    return false;
  selected_preset_ = selected_preset;
  stats_.desired_revision = revision;
  return true;
}

void ProductionScreenPipeline::runAdaptiveControl() {
  const auto now = monotonicMs();
  std::uint64_t profile_generation;
  std::uint64_t revision;
  std::uint64_t applied_revision;
  std::size_t selected;
  bool adaptive_enabled;
  {
    std::scoped_lock lock(mutex_);
    profile_generation = stats_.profile_generation;
    revision = stats_.desired_revision;
    applied_revision = stats_.applied_revision;
    selected = selected_preset_;
    adaptive_enabled = stats_.adaptive_enabled;
  }
  // A request arriving after issuance cannot be acknowledged by an already
  // submitted input. Sequence numbers are assigned at encoder admission.
  (void)keyframes_.requestThrough(profile_generation, keyframe_intents_->load());
  const auto keyframe_action = keyframes_.poll(now, encoder_->stats().submitted);
  if (keyframe_action == KeyframeAction::exhausted) {
    // A lost device is not load: run() reports it so the utility is retired.
    if (deviceLost()) throw std::runtime_error("Screen GPU device was lost");
    if (recoverEncoderInPlace(now)) return;
    std::scoped_lock lock(mutex_);
    // Sustained load, not a broken device: starting the share again can work.
    failure_ = ScreenPublicationFailure{
        "screen_keyframe_progress_deadline",
        "Bounded keyframe requests produced no confirmed publication progress",
        "screen_keyframe", true};
    state_ = ProductionScreenPipelineState::failed;
    stop_requested_ = true;
    return;
  }
  if (keyframe_action == KeyframeAction::request) {
    encoder_->requestKeyFrame();
    std::scoped_lock lock(mutex_);
    ++stats_.keyframe_requests;
  }
  if (!adaptive_enabled) return;
  const bool desired_changed = revision != applied_revision;
  if (desired_changed) { reconfigure(selected, revision); return; }
  const auto update = encoder_->bitrateUpdate();
  if (update.outcome == BitrateUpdateOutcome::unsafe) {
    std::scoped_lock lock(mutex_);
    failure_ = ScreenPublicationFailure{"screen_bitrate_update_unsafe",
        "Encoder control lost liveness or reported device removal", "encoder_control", false, true};
    state_ = ProductionScreenPipelineState::failed;
    stop_requested_ = true;
    return;
  }
  if (bitrate_command_ != bitrate_completed_ && update.revision == bitrate_command_ &&
      update.outcome != BitrateUpdateOutcome::pending) {
    bitrate_completed_ = bitrate_command_;
    std::scoped_lock lock(mutex_);
    // A frame rate takes effect with its confirmed command; a rejected command
    // keeps both, so the stream never pairs fewer frames with an old budget.
    if (pending_fps_ && pending_fps_->revision == update.revision) {
      if (update.outcome == BitrateUpdateOutcome::applied) {
        admitted_fps_ = pending_fps_->frame_rate;
        stats_.admitted_fps = admitted_fps_;
      }
      pending_fps_.reset();
    }
    if (!stop_requested_ && revision == stats_.desired_revision) {
      stats_.bitrate = update;
      if (update.outcome != BitrateUpdateOutcome::applied) stats_.quality_warning = true;
    }
  }
  if (!desired_changed && now - last_policy_ms_ < 500) return;
  const auto current = stats();
  AdaptiveMeasurements m;
  m.now_ms = now;
  m.interval_ms = last_policy_ms_ ? now - last_policy_ms_ : 500;
  m.selected_preset = current.current_profile;
  m.applied_bitrate = update.applied_bitrate;
  m.frame_rate = admitted_fps_;
  m.live_update_available = update.available;
  m.update_pending = bitrate_command_ != bitrate_completed_;
  m.paused = paused_.load();
  m.available_outgoing_bitrate = current.network.available_outgoing_bitrate;
  // A current control value; the independently sampled link must still be
  // fresh below.
  m.sender_bitrate_allocation = current.network.sender_bitrate_allocation;
  m.network_measurement_fresh = current.network.measured_at_ms > 0 &&
                                current.network.measured_at_ms <= now &&
                                now - current.network.measured_at_ms <= 2000;
  m.capture_age_ms =
      static_cast<std::uint32_t>((std::min)(current.capture_age_last_us / 1000, 60'000ULL));
  m.convert_age_ms = static_cast<std::uint32_t>(
      (std::min)(current.converter.gpu_duration_last_us / 1000, 60'000ULL));
  m.publish_age_ms =
      static_cast<std::uint32_t>((std::min)(current.publish_age_last_us / 1000, 60'000ULL));
  const auto frame_interval = static_cast<std::uint64_t>(frameIntervalUs());
  m.publication_gpu_pressure_permille = static_cast<std::uint32_t>(
      (std::min)(current.converter.gpu_duration_last_us * 1000 / frame_interval, 1000ULL));
  if (previous_policy_stats_) {
    const auto& previous = *previous_policy_stats_;
    m.encoder_inputs = delta(current.encoder.submitted, previous.encoder.submitted);
    m.encoder_outputs = delta(current.encoder.encoded, previous.encoder.encoded);
    const auto captures = delta(current.capture_frames, previous.capture_frames);
    // New captured/converted input makes the output delta meaningful even when
    // that delta is zero. Requiring output would hide an encoder progress stall.
    m.local_measurements_fresh = captures > 0 &&
        current.converter.converted > previous.converter.converted;
    // Last-value diagnostics are not fresh pressure samples during a static
    // capture. Unknown cadence must neither downgrade nor authorize recovery.
    if (captures == 0) m.capture_age_ms = 0;
    if (current.converter.converted == previous.converter.converted) {
      m.convert_age_ms = 0;
      m.publication_gpu_pressure_permille = 0;
    }
    if (current.encoder.encoded == previous.encoder.encoded) m.publish_age_ms = 0;
    // Captures dropped for a full pacer queue are a network symptom: the
    // sender budget already lowers the target for it. Counting them here would
    // also set a local cap that outlives the congestion by minutes.
    const auto dropped =
        delta(current.conversion_drops, previous.conversion_drops) +
        delta(current.encoder_rejections, previous.encoder_rejections) +
        delta(current.stale_encoded_drops, previous.stale_encoded_drops) +
        delta(current.sender.superseded, previous.sender.superseded) +
        delta(current.encoder.output_superseded, previous.encoder.output_superseded);
    m.backpressure_permille =
        captures ? static_cast<std::uint32_t>((std::min)(dropped * 1000 / captures, 1000ULL)) : 0;
    if (current.encoder.output_superseded > previous.encoder.output_superseded)
      keyframe_intents_->fetch_add(1);
  }
  previous_policy_stats_ = current;
  last_policy_ms_ = now;
  const auto decision = evaluateAdaptiveScreenPolicy(m, policy_state_);
  policy_state_ = decision.next;
  applyLoadLevel(load_governor_.observe(now, decision.local_measured,
      decision.local_pressure != AdaptiveReason::healthy, profile_.frames_per_second >= 60));
  applyResolutionScale(decision.resolution_scale_step, now);
  {
    std::scoped_lock lock(mutex_);
    stats_.decision_reason = decision.reason;
    stats_.network_target_bitrate = decision.network_target;
    stats_.local_ceiling_bitrate = decision.next.local_ceiling.value_or(0);
    stats_.resolution_scale_step = network_scale_step_;
    // Re-read revision before applying a decision from the immutable sample.
    if (revision != stats_.desired_revision || stop_requested_) return;
    stats_.quality_warning = decision.next.warning || !update.available ||
        update.outcome == BitrateUpdateOutcome::rejected;
    if (decision.action == AdaptiveAction::keep) {
      // Without live encoder control, admission alone follows the budget.
      if (!update.available && decision.frame_rate) {
        admitted_fps_ = decision.frame_rate;
        stats_.admitted_fps = admitted_fps_;
      }
      return;
    }
    const auto command = bitrate_command_ + 1;
    if (encoder_->requestBitrate(command, decision.target_bitrate)) {
      bitrate_command_ = command;
      pending_fps_ = PendingFrameRate{command, decision.frame_rate};
      ++stats_.bitrate_updates;
      stats_.target_bitrate = decision.target_bitrate;
      policy_state_ = recordAdaptiveBitrateAttempt(policy_state_, now);
    }
  }
}

bool ProductionScreenPipeline::recoverEncoderInPlace(std::uint64_t now) {
  if (!encoder_recoveries_.available(now)) return false;
  try {
    if (!replaceEncoder(output_)) return false;
  } catch (const EncoderReplacementRefused&) {
    if (deviceLost()) throw;
    return false;
  }
  encoder_recoveries_.consume(now);
  std::scoped_lock lock(mutex_);
  ++stats_.encoder_recoveries;
  return true;
}

std::int64_t ProductionScreenPipeline::frameIntervalUs() const noexcept {
  return static_cast<std::int64_t>(1'000'000 / output_.frames_per_second);
}

void ProductionScreenPipeline::applyLoadLevel(ScreenLoadLevel level) {
  if (scheduling_boost_) scheduling_boost_->set(level != ScreenLoadLevel::normal);
  const bool reduced = level == ScreenLoadLevel::reduced_frame_rate;
  if (reduced != frame_rate_reduced_) {
    // The encoder itself runs at the new rate: CBR budgets bits per
    // configured frame, so only skipping input would also halve the bitrate.
    auto output = output_;
    output.frames_per_second = reduced ? profile_.frames_per_second / 2 : profile_.frames_per_second;
    // Retried on the next sample while borrowed frames are still in flight;
    // a failed replacement keeps the current encoder and rate.
    try {
      if (replaceEncoder(output)) frame_rate_reduced_ = reduced;
    } catch (const EncoderReplacementRefused&) {
      if (deviceLost()) throw;
    }
  }
  std::scoped_lock lock(mutex_);
  stats_.load_level = level;
  if (scheduling_boost_) stats_.scheduling = scheduling_boost_->stats();
}

ScreenVideoProfile ProductionScreenPipeline::effectiveBox(std::uint8_t step) const noexcept {
  auto box = profile_;
  if (stats_.adaptive_enabled && step > 0 &&
      stats_.current_profile < kAdaptiveScreenProfiles.size()) {
    const auto tier = adaptiveResolutionTier(
        kAdaptiveScreenProfiles[stats_.current_profile], step);
    box.width = (std::min)(box.width, tier.width);
    box.height = (std::min)(box.height, tier.height);
  }
  return box;
}

void ProductionScreenPipeline::applyResolutionScale(std::uint8_t step, std::uint64_t now_ms) {
  if (step == network_scale_step_) {
    scale_refused_until_ms_ = 0;
    return;
  }
  if (scale_refused_until_ms_ && now_ms < scale_refused_until_ms_) return;
  auto wanted = fitScreenOutput(effectiveBox(step), source_width_, source_height_);
  wanted.frames_per_second = output_.frames_per_second;
  if (wanted.width == output_.width && wanted.height == output_.height) {
    network_scale_step_ = step;
    scale_refused_until_ms_ = 0;
    pending_output_.reset();
    return;
  }
  try {
    if (resizeOutput(wanted)) {
      network_scale_step_ = step;
      scale_refused_until_ms_ = 0;
      pending_output_.reset();
    }
  } catch (const EncoderReplacementRefused&) {
    if (deviceLost()) throw;
    // Back off MFT re-probing when a driver refuses the scaled output size.
    scale_refused_until_ms_ = now_ms + 10'000;
  }
}

void ProductionScreenPipeline::reconfigure(std::size_t target, std::uint64_t revision) {
  {
    std::scoped_lock lock(mutex_);
    if (stop_requested_ || revision != stats_.desired_revision) return;
    stats_.reconfiguring = true;
    state_ = ProductionScreenPipelineState::starting;
    ++stats_.profile_changes;
    policy_state_ = {};
    network_scale_step_ = 0;
    scale_refused_until_ms_ = 0;
    stats_.resolution_scale_step = 0;
    profile_deadline_ = std::chrono::steady_clock::now() + std::chrono::seconds{10};
  }
  const auto deadline = profile_deadline_;
  if (owns_preview_) {
    LocalScreenPreview::processPreview().stopPublication();
    owns_preview_ = false;
  }
  const bool capture_stopped = capture_pipeline_->stop(deadline);
  const auto drained = drainGeneration(deadline, capture_stopped);
  if (!drained.ok)
    throw std::runtime_error(drained.failure
                                 ? drained.failure->message
                                 : "Profile transition did not drain its old generation");
  std::unique_ptr<GpuScreenConverter> old_converter;
  std::shared_ptr<HardwareH264Encoder> old_encoder;
  std::unique_ptr<ProductionScreenSender> old_sender;
  std::shared_ptr<ScreenPublicationAdapter> old_adapter;
  {
    std::scoped_lock lock(mutex_);
    if (stop_requested_) return;
    // Only an explicit user operation reaches resource replacement.
    revision = stats_.desired_revision;
    target = selected_preset_;
    if ((supported_profiles_ & (1U << target)) == 0)
      throw std::runtime_error("Selected preset is not admitted");
    retired_publication_consumed_ += sender_->stats().consumed;
    old_converter = std::move(converter_);
    old_encoder = std::move(encoder_);
    old_sender = std::move(sender_);
    old_adapter = std::move(adapter_);
    keyframe_intents_.reset();
    ++stats_.profile_generation;
    stats_.current_profile = target;
    attempt_revision_ = revision;
    published_ = false;
    cadence_.reset();
  }
  // No second generation is allocated until the drained generation is gone.
  old_sender.reset();
  old_adapter.reset();
  old_encoder.reset();
  old_converter.reset();
  const auto& p = kAdaptiveScreenProfiles[target];
  createGeneration({p.width, p.height, p.fps, p.target_bitrate});
  if (paused_.load()) adapter_->setPaused(true);
  minimum_capture_timestamp_100ns_ = screenSteadyTimestamp100ns();
  if (!capture_pipeline_->restart())
    throw std::runtime_error("Capture frame generation did not restart after drain");
  const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
      deadline - std::chrono::steady_clock::now());
  if (remaining.count() <= 0) throw std::runtime_error("Profile transition deadline exceeded");
  const auto started = startGeneration(remaining);
  if (!started.ok)
    throw std::runtime_error(started.failure ? started.failure->message
                                             : "Replacement profile could not start");
  bitrate_command_ = bitrate_completed_ = 0;
  previous_policy_stats_.reset();
  last_policy_ms_ = 0;
  admitted_fps_ = 0;
  pending_fps_.reset();
  {
    std::scoped_lock lock(mutex_);
    stats_.admitted_fps = 0;
  }
  requestStartBitrate();
}

void ProductionScreenPipeline::requestStartBitrate() {
  std::uint32_t start;
  {
    std::scoped_lock lock(mutex_);
    if (!stats_.adaptive_enabled) return;
    start = adaptiveStartBitrate(kAdaptiveScreenProfiles[stats_.current_profile]);
  }
  // The encoder takes the command before its first input, so the opening
  // keyframe is already inside the budget WebRTC starts with.
  if (start >= output_.bitrate || !encoder_->requestBitrate(bitrate_command_ + 1, start)) return;
  ++bitrate_command_;
  policy_state_ = recordAdaptiveBitrateAttempt(policy_state_, monotonicMs());
  std::scoped_lock lock(mutex_);
  stats_.target_bitrate = start;
  ++stats_.bitrate_updates;
}
}  // namespace syrnike::windows_media::screen
