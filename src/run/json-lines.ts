import { StringDecoder } from 'node:string_decoder';

/** Puts lines back together from chunks of a stream */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8');
  private partial = '';

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: Buffer): void {
    const parts = (this.partial + this.decoder.write(chunk)).split('\n');
    this.partial = parts.pop()!;
    for (const line of parts) {
      if (line) this.onLine(line);
    }
  }

  /** Length of the line in progress */
  get pending(): number {
    return this.partial.length;
  }
}

/** One JSON value per line. Lines that aren't JSON are dropped. */
export class JsonLines extends LineSplitter {
  constructor(onValue: (value: unknown) => void) {
    super((line) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return;
      }

      onValue(value);
    });
  }
}
