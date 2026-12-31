// The model's replies the demo starts with, recorded by scripts/record_demo.ts. Anything else a visitor writes goes to the
// live model when there is a key.
import { fileURLToPath } from 'node:url';

export const REPLIES = fileURLToPath(new URL('./replies.json', import.meta.url));
