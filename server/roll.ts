/** Seconds from bets closing to the countdown: the marbles roll from behind the ramp's bar into their places in the
 *  line-up (src/scenes/pour.js, which plays its roll in it). The server starts the race this much, then the
 *  countdown, after bets close; local mode does the same, from when the race is ready if that is after bets close
 *  (rollSlot). Chosen from how long the roll takes for seven marbles: its 99th percentile over many line-ups and
 *  results (4.8 s), rounded up to the next half second. */
export const ROLL_SECONDS = 5

/** Local mode's roll slot (src/local.js): bets closed at closedAt and the race was ready at readyAt (performance.now()
 *  times); countdown: seconds from the end of the slot to GO. The slot starts when bets close, or when the race is
 *  ready if that is later (local mode sets the race's start itself, so a race ready late still gets the whole slot:
 *  the page was there and on time, and the roll plays at its own pace from the bar). */
export function rollSlot(closedAt: number, readyAt: number, countdown: number) {
  const at = Math.max(readyAt, closedAt)
  return { at, until: at + ROLL_SECONDS * 1000, goAt: at + (ROLL_SECONDS + countdown) * 1000 }
}
