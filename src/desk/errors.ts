export class DeskError extends Error {
  readonly code: 'not_found' | 'not_open' | 'already_done' | 'forbidden' | 'bad_input';
  constructor(code: DeskError['code'], message: string) { super(message); this.code = code; }
}
