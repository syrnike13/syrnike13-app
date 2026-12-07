#include "screen/adaptive_screen_policy.hpp"
#include <algorithm>
#include <cmath>

namespace syrnike::windows_media::screen {
namespace {
std::uint32_t roundedBitrate(std::uint64_t value, std::uint64_t minimum,
                             std::uint64_t maximum) noexcept {
  return static_cast<std::uint32_t>(std::clamp(value / 25'000 * 25'000, minimum, maximum));
}
std::uint32_t tierBitrate(std::uint64_t value, std::uint32_t min_bitrate,
                          std::uint32_t max_bitrate) noexcept {
  return roundedBitrate(value, min_bitrate, max_bitrate);
}
// Below the floor the command may drop to an eighth of it.
std::uint32_t commandBitrate(std::uint64_t value, std::uint32_t min_bitrate,
                             std::uint32_t max_bitrate) noexcept {
  return roundedBitrate(value, min_bitrate / 8 / 25'000 * 25'000, max_bitrate);
}
// What the network allows this stream now. Unknown when stale or missing.
std::optional<std::uint64_t> networkBudget(const AdaptiveMeasurements& m,
                                           const AdaptiveScreenProfile& preset) noexcept {
  if (!m.network_measurement_fresh) return std::nullopt;
  // WebRTC never estimates beyond the declared maxima, so a budget near the
  // video maximum (the rest went to audio) is capped, not constrained: the
  // full preset needs no overshoot margin.
  if (m.sender_bitrate_allocation) {
    const auto alloc = *m.sender_bitrate_allocation;
    const auto max_rate = static_cast<std::uint64_t>(preset.max_bitrate);
    const auto full_threshold = max_rate * kAdaptiveFullBudgetPermille / 1000;
    if (alloc >= full_threshold) return (std::max)(alloc, max_rate);
    const auto ramp_start = max_rate * kAdaptiveAllocationPermille / 1000;
    if (alloc > ramp_start && full_threshold > ramp_start) {
      // Smoothly bridge the 95% overshoot margin to the full preset between
      // 95% and 97% so minor audio fluctuations cannot create a step cliff.
      const auto low = ramp_start * kAdaptiveAllocationPermille / 1000;
      const auto span = full_threshold - ramp_start;
      return low + (max_rate - low) * (alloc - ramp_start) / span;
    }
    return alloc * kAdaptiveAllocationPermille / 1000;
  }
  if (m.available_outgoing_bitrate)
    return *m.available_outgoing_bitrate * kAdaptiveLinkPermille / 1000;
  return std::nullopt;
}
}  // namespace

std::uint8_t adaptiveMaxResolutionScaleStep(const AdaptiveScreenProfile& preset) noexcept {
  if (preset.width >= 1920 && preset.height >= 1080) return 2;
  if (preset.width >= 1280 && preset.height >= 720) return 1;
  return 0;
}

AdaptiveResolutionTier adaptiveResolutionTier(const AdaptiveScreenProfile& preset,
                                              std::uint8_t scale_step) noexcept {
  const auto clamped = (std::min)(scale_step, adaptiveMaxResolutionScaleStep(preset));
  const bool high_fps = preset.fps >= 60;
  if (preset.width >= 1920 && preset.height >= 1080) {
    if (clamped == 0) {
      return {preset.width, preset.height, preset.min_bitrate, preset.max_bitrate,
              high_fps ? 2'500'000U : 1'500'000U, 0U};
    }
    if (clamped == 1) {
      return {1280U, 720U, high_fps ? 750'000U : 500'000U,
              (std::min)(preset.max_bitrate, high_fps ? 4'500'000U : 3'000'000U),
              high_fps ? 1'100'000U : 700'000U, high_fps ? 3'500'000U : 2'200'000U};
    }
    return {960U, 540U, high_fps ? 400'000U : 250'000U,
            (std::min)(preset.max_bitrate, high_fps ? 2'200'000U : 1'400'000U),
            0U, high_fps ? 1'600'000U : 1'000'000U};
  }
  if (preset.width >= 1280 && preset.height >= 720) {
    if (clamped == 0) {
      return {preset.width, preset.height, preset.min_bitrate, preset.max_bitrate,
              high_fps ? 900'000U : 600'000U, 0U};
    }
    return {960U, 540U, high_fps ? 400'000U : 250'000U,
            (std::min)(preset.max_bitrate, high_fps ? 2'000'000U : 1'300'000U),
            0U, high_fps ? 1'400'000U : 950'000U};
  }
  return {preset.width, preset.height, preset.min_bitrate, preset.max_bitrate, 0U, 0U};
}

std::uint32_t adaptiveMinimumFrameRate(const AdaptiveScreenProfile& preset) noexcept {
  return (std::min)(30U, preset.fps);
}

std::uint32_t adaptiveStartBitrate(const AdaptiveScreenProfile& preset) noexcept {
  return tierBitrate(static_cast<std::uint64_t>(preset.max_bitrate) *
                         kAdaptiveStartPermille / 1000, preset.min_bitrate, preset.max_bitrate);
}

AdaptivePolicyState recordAdaptiveBitrateAttempt(
    const AdaptivePolicyState& previous, std::uint64_t now) noexcept {
  auto next = previous;
  next.last_change_ms = now;
  return next;
}

AdaptiveDecision evaluateAdaptiveScreenPolicy(
    const AdaptiveMeasurements& m, const AdaptivePolicyState& previous) noexcept {
  AdaptiveDecision d;
  d.next = previous;
  d.target_bitrate = m.applied_bitrate;
  d.resolution_scale_step = previous.resolution_scale_step;
  if (m.selected_preset >= kAdaptiveScreenProfiles.size()) {
    d.reason = AdaptiveReason::capability;
    d.next.warning = true;
    d.next.healthy_since_ms.reset();
    return d;
  }
  const auto& preset = kAdaptiveScreenProfiles[m.selected_preset];
  d.next.resolution_scale_step =
      (std::min)(previous.resolution_scale_step, adaptiveMaxResolutionScaleStep(preset));
  d.resolution_scale_step = d.next.resolution_scale_step;
  const auto current_fps = m.frame_rate ? m.frame_rate : preset.fps;
  d.frame_rate = current_fps;
  const auto network = networkBudget(m, preset);
  if (network)
    d.network_target = static_cast<std::uint32_t>((std::min)(
        *network, static_cast<std::uint64_t>(preset.max_bitrate)));
  if (!m.live_update_available) {
    d.reason = AdaptiveReason::capability;
    d.next.warning = true;
    d.next.healthy_since_ms.reset();
    d.next.resolution_down_since_ms.reset();
    d.next.resolution_up_since_ms.reset();
    // Admission does not depend on encoder control: with the command fixed,
    // admitted frames alone keep the stream inside the budget.
    if (network && m.applied_bitrate)
      d.frame_rate = *network >= m.applied_bitrate ? preset.fps
          : std::clamp(static_cast<std::uint32_t>(std::lround(
                static_cast<double>(preset.fps) * *network / m.applied_bitrate)),
                adaptiveMinimumFrameRate(preset), preset.fps);
    return d;
  }
  // A paused share sends nothing; its (possibly zero) budget says nothing.
  if (m.paused) {
    d.next.healthy_since_ms.reset();
    d.next.resolution_down_since_ms.reset();
    d.next.resolution_up_since_ms.reset();
    d.next.pressure_samples = 0;
    d.reason = AdaptiveReason::insufficient_measurements;
    return d;
  }
  if (previous.last_sample_ms && (m.now_ms <= *previous.last_sample_ms ||
      m.now_ms - *previous.last_sample_ms < 500)) {
    d.reason = AdaptiveReason::insufficient_measurements;
    return d;
  }
  d.next.last_sample_ms = m.now_ms;
  if (m.update_pending || m.interval_ms < 250 || m.interval_ms > 1500 ||
      (previous.last_sample_ms && m.now_ms - *previous.last_sample_ms > 1500)) {
    d.next.healthy_since_ms.reset();
    d.next.resolution_down_since_ms.reset();
    d.next.resolution_up_since_ms.reset();
    d.next.pressure_samples = 0;
    d.reason = AdaptiveReason::insufficient_measurements;
    return d;
  }

  // Automatic resolution scaling under sustained bandwidth shortage or
  // sustained recovery. Stepping down gives far more bits per pixel than
  // starving 1080p at low bitrates; hysteresis avoids resolution flapping.
  if (network) {
    const auto current_step = d.next.resolution_scale_step;
    const auto current_tier = adaptiveResolutionTier(preset, current_step);
    if (current_tier.down_below_bitrate > 0 && *network < current_tier.down_below_bitrate) {
      d.next.resolution_up_since_ms.reset();
      if (!previous.resolution_down_since_ms) {
        d.next.resolution_down_since_ms = m.now_ms;
      } else if (m.now_ms - *previous.resolution_down_since_ms >= kAdaptiveResolutionDownMs) {
        d.next.resolution_scale_step = static_cast<std::uint8_t>(current_step + 1);
        d.next.resolution_down_since_ms.reset();
      }
    } else if (current_step > 0 && current_tier.up_above_bitrate > 0 &&
               *network >= current_tier.up_above_bitrate) {
      d.next.resolution_down_since_ms.reset();
      if (!previous.resolution_up_since_ms) {
        d.next.resolution_up_since_ms = m.now_ms;
      } else if (m.now_ms - *previous.resolution_up_since_ms >= kAdaptiveResolutionUpMs) {
        d.next.resolution_scale_step = static_cast<std::uint8_t>(current_step - 1);
        d.next.resolution_up_since_ms.reset();
      }
    } else {
      d.next.resolution_down_since_ms.reset();
      d.next.resolution_up_since_ms.reset();
    }
  } else {
    d.next.resolution_down_since_ms.reset();
    d.next.resolution_up_since_ms.reset();
  }
  d.resolution_scale_step = d.next.resolution_scale_step;
  const auto tier = adaptiveResolutionTier(preset, d.next.resolution_scale_step);

  // Local resources: bounded cuts on sustained evidence, slow verified recovery.
  const auto age = (std::max)({m.capture_age_ms, m.convert_age_ms, m.publish_age_ms});
  // Local (GPU, encoder, frame age) load of this sample, judged even when the
  // network also suffers: a lossy link must not hide a GPU starved by a game
  // from the load governor, which schedules the share and trades frame rate.
  AdaptiveReason local_pressure = AdaptiveReason::healthy;
  if (m.local_measurements_fresh) {
    if (m.publication_gpu_pressure_permille >= 850) local_pressure = AdaptiveReason::gpu;
    else if (m.encoder_inputs >= 4 && m.encoder_outputs * 10 < m.encoder_inputs * 7)
      local_pressure = AdaptiveReason::encoder;
    else if (age > preset.frame_age_budget_ms) local_pressure = AdaptiveReason::frame_age;
  }
  d.local_measured = m.local_measurements_fresh;
  d.local_pressure = local_pressure;
  // Pacer queueing is not local starvation: it follows the local verdict.
  AdaptiveReason pressure = local_pressure;
  if (m.local_measurements_fresh && pressure == AdaptiveReason::healthy &&
      m.backpressure_permille >= 250)
    pressure = AdaptiveReason::backpressure;
  if (pressure != AdaptiveReason::healthy) {
    const bool emergency = age >= 300 || m.publication_gpu_pressure_permille >= 980;
    d.next.healthy_since_ms.reset();
    d.next.pressure_samples = pressure == previous.previous_pressure
        ? (std::min)(previous.pressure_samples + 1, 3U) : 1;
    d.next.previous_pressure = pressure;
    if (d.next.pressure_samples >= (emergency ? 2U : 3U)) {
      const auto base = (std::min)(previous.local_ceiling.value_or(m.applied_bitrate),
                                   m.applied_bitrate);
      d.next.local_ceiling = tierBitrate(static_cast<std::uint64_t>(base) * 3 / 4,
                                         tier.min_bitrate, preset.max_bitrate);
      d.next.local_reason = pressure;
      d.next.pressure_samples = 0;  // A further cut needs fresh evidence.
    }
  } else {
    d.next.pressure_samples = 0;
    d.next.previous_pressure = AdaptiveReason::healthy;
    const bool local_healthy = m.local_measurements_fresh && age < 75 &&
        m.publication_gpu_pressure_permille < 600 && m.backpressure_permille < 50 &&
        m.encoder_inputs >= 4 && m.encoder_outputs * 10 >= m.encoder_inputs * 9;
    if (!local_healthy || !previous.local_ceiling) {
      d.next.healthy_since_ms.reset();
    } else if (!previous.healthy_since_ms) {
      d.next.healthy_since_ms = m.now_ms;
    } else if (m.now_ms - *previous.healthy_since_ms >= kAdaptiveLocalRecoveryMs) {
      const auto ceiling = *previous.local_ceiling;
      const auto raised = tierBitrate(ceiling + (std::max)(25'000U, ceiling / 4),
                                      tier.min_bitrate, preset.max_bitrate);
      if (raised >= preset.max_bitrate) d.next.local_ceiling.reset();
      else d.next.local_ceiling = raised;
      d.next.healthy_since_ms = m.now_ms;  // Each step needs its own interval.
    }
  }

  std::uint32_t target = m.applied_bitrate, target_fps = preset.fps;
  bool local_limits = false;
  const bool below_floor = network && *network < tier.min_bitrate;
  if (below_floor) {
    // Below the tier floor the stream must still fit WebRTC's budget, or the
    // pacer queue keeps the estimate from ever recovering. Smooth motion goes
    // last: per-frame quality falls first, to half the floor at the full rate;
    // then the frame rate, holding that quality, down to its minimum; only then
    // per-frame quality again.
    const auto clarity_floor = tier.min_bitrate / 2;
    target_fps = *network >= clarity_floor ? preset.fps
        : std::clamp(static_cast<std::uint32_t>(std::lround(
              static_cast<double>(preset.fps) * *network / clarity_floor)),
              adaptiveMinimumFrameRate(preset), preset.fps);
    // The encoder budgets per configured frame, so the admitted frames need a
    // proportionally larger command to carry the whole stream budget.
    target = commandBitrate(*network * preset.fps / target_fps, tier.min_bitrate, tier.max_bitrate);
  } else if (network) {
    auto wanted = *network;
    local_limits = d.next.local_ceiling && *d.next.local_ceiling < wanted;
    if (local_limits) wanted = *d.next.local_ceiling;
    target = tierBitrate(wanted, tier.min_bitrate, tier.max_bitrate);
  } else {
    // An unknown network never raises; a local cap can still lower.
    target_fps = current_fps;
    local_limits = d.next.local_ceiling && *d.next.local_ceiling < target;
    if (local_limits) target = *d.next.local_ceiling;
  }
  // What reaches the network: the command scaled by admitted frames.
  const auto stream = static_cast<std::uint64_t>(target) * target_fps / preset.fps;
  const auto current_stream = static_cast<std::uint64_t>(m.applied_bitrate) * current_fps / preset.fps;
  d.next.warning = d.next.local_ceiling.has_value() || below_floor ||
                   d.next.resolution_scale_step > 0;
  d.reason = pressure != AdaptiveReason::healthy ? pressure
      : local_limits ? d.next.local_reason
      : !network ? AdaptiveReason::insufficient_measurements
      : *network < current_stream ? AdaptiveReason::network : AdaptiveReason::healthy;

  const bool at_minimum = target_fps == adaptiveMinimumFrameRate(preset) &&
                          target == commandBitrate(0, tier.min_bitrate, tier.max_bitrate);
  if (target == m.applied_bitrate && target_fps == current_fps) {
    if ((target == tier.min_bitrate && (below_floor || local_limits)) || at_minimum)
      d.reason = AdaptiveReason::minimum_bitrate;
    return d;
  }
  const bool decrease = stream < current_stream;
  // Decreases use a 10% deadband so minor budget dips (including audio
  // fluctuations across the 97% full-budget threshold) do not thrash bitrate
  // updates. Increases use a tighter 5% deadband so the encoder tracks WebRTC
  // GCC's gradual ramp-up instead of stalling BWE in application-limited mode.
  const auto difference = decrease ? current_stream - stream : stream - current_stream;
  const auto deadband = decrease ? current_stream / 10 : current_stream / 20;
  if (target_fps == current_fps && difference < deadband &&
      target != tier.max_bitrate && target != tier.min_bitrate)
    return d;
  if (previous.last_change_ms && m.now_ms - *previous.last_change_ms <
      (decrease ? kAdaptiveDecreaseIntervalMs : kAdaptiveIncreaseIntervalMs)) {
    d.reason = AdaptiveReason::cooldown;
    return d;
  }
  d.action = AdaptiveAction::update_bitrate;
  d.target_bitrate = target;
  d.frame_rate = target_fps;
  d.reason = !decrease ? AdaptiveReason::healthy
      : local_limits ? d.next.local_reason : AdaptiveReason::network;
  return d;
}
}  // namespace syrnike::windows_media::screen
