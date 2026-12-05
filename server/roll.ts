/** Seconds from bets closing to the countdown: the marbles roll from behind the ramp's bar into their places in the
 *  line-up (src/scenes/pour.js, which plays its roll in it). The server starts the race this much, then the
 *  countdown, after bets close; local mode does the same. Chosen from how long the roll takes for seven marbles: its
 *  99th percentile over many line-ups and results (4.8 s), rounded up to the next half second. */
export const ROLL_SECONDS = 5
