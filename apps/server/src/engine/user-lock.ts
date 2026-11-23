export class UserLock {
  private readonly tails = new Map<string, Promise<void>>();

  async withLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(userId, current);

    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.tails.get(userId) === current) {
        this.tails.delete(userId);
      }
    }
  }

  get activeLockCount(): number {
    return this.tails.size;
  }
}
