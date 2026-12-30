import { HttpException } from '@nestjs/common';
import { setBounded } from './bounded-map';

const WINDOW_MS = 15 * 60_000;

/**
 * Limits wrong passwords and codes, kept in memory per API process. After `max` wrong attempts, each within 15 minutes
 * of the one before, further ones are refused until 15 minutes after the last.
 */
export class AttemptLimit {
  private readonly attempts = new Map<string, { count: number; until: number }>();
  constructor(private readonly max: number) {}

  /**
   * Runs a check and returns its answer, where null or false means wrong; 429 while the limit is reached. An attempt
   * counts from the moment it arrives. A right answer clears the count, and a check that fails (the database is away)
   * takes its own attempt back.
   */
  async check<T>(key: string, attempt: () => Promise<T>): Promise<T> {
    const now = Date.now(),
      earlier = this.attempts.get(key),
      count = earlier && earlier.until > now ? earlier.count : 0;
    if (count >= this.max) throw new HttpException('Too many attempts; retry in 15 minutes', 429);
    setBounded(this.attempts, key, { count: count + 1, until: now + WINDOW_MS }, (entry) => entry.until <= Date.now());
    try {
      const answer = await attempt();
      if (answer) this.attempts.delete(key);
      return answer;
    } catch (error) {
      const entry = this.attempts.get(key);
      if (entry) entry.count -= 1;
      throw error;
    }
  }
}
