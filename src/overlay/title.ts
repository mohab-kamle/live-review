// The tab title, with who else is on this page. The app owns its title; the overlay only ever puts
// a count in front of it and takes that count off again, so nothing is stacked and nothing the app
// wrote is lost.
const PREFIX = /^\u{1F465}\d+ · /u;

/** A title with any presence count taken off: what the app itself last wrote. */
export function bareTitle(title: string): string {
  let bare = title;
  while (PREFIX.test(bare)) bare = bare.replace(PREFIX, '');
  return bare;
}

/**
 * The title to show for a page. Two or more people here put the count in front; fewer than two
 * leave the app's title as it is. An already-counted title is never counted twice.
 */
export function titleWithPresence(original: string, here: number): string {
  const bare = bareTitle(original);
  return here >= 2 ? `\u{1F465}${here} · ${bare}` : bare;
}

/** Keeps the document title in step with both the app's changes and the crowd on this page. */
export class TabTitle {
  private readonly observer: MutationObserver;
  private readonly doc: Document;
  private original: string;
  private here = 0;
  /** The last title we wrote ourselves, so our own writes are not mistaken for the app's. */
  private written = '';

  constructor(doc: Document) {
    this.doc = doc;
    this.original = bareTitle(doc.title);
    this.observer = new MutationObserver(() => this.sync());
    this.observer.observe(doc.head ?? doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    this.apply();
  }

  /** How many people are on this page, this tab included. */
  set(here: number): void {
    this.here = here;
    this.apply();
  }

  /** The title changed under us: keep what the app wrote, and put our count back in front. */
  private sync(): void {
    const current = this.doc.title;
    if (current === this.written) return;
    this.original = bareTitle(current);
    this.apply();
  }

  private apply(): void {
    const next = titleWithPresence(this.original, this.here);
    this.written = next;
    if (this.doc.title !== next) this.doc.title = next;
  }
}
