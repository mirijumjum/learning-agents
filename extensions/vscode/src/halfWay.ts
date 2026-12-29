// Keeps up to date what the start screen says is half way in the repository. It asks Git only while that screen is there.
import { Moment, momentOf } from "./core/moment";

/** Without a reason to think that it has changed, it is not read again before this. */
const FRESH_MS = 10_000;

export class HalfWay {
  moment: Moment | undefined;
  private readAt = 0;
  private reading = false;
  /** Something changed while it was being read. */
  private again = false;

  constructor(private readonly root: () => string | undefined, private readonly isShown: () => boolean, private readonly notify: () => void) {}

  /** `changed`: something has happened that may change it. */
  look(changed = false): void {
    if (!this.isShown() || (!changed && Date.now() - this.readAt < FRESH_MS)) {
      return;
    }
    if (this.reading) {
      this.again ||= changed;
      return;
    }
    void this.read();
  }

  private async read(): Promise<void> {
    this.reading = true;
    this.readAt = Date.now();
    const root = this.root();
    const now = root ? await momentOf(root) : undefined;
    this.reading = false;
    const different = now?.changes !== this.moment?.changes || now?.conflicts !== this.moment?.conflicts;
    this.moment = now;
    if (different) {
      this.notify();
    }
    if (this.again) {
      this.again = false;
      this.look(true);
    }
  }
}
