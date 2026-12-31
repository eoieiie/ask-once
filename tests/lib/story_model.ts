// A stand-in model for the demo's story: it reads the prompt the way the real one would, for the few cases the story needs.
import { LlmError, type Llm, type LlmReply, type LlmRequest } from '../../src/llm/llm.ts';

export class StoryLlm implements Llm {
  readonly label = 'story replies';
  calls = 0;
  async complete(req: LlmRequest): Promise<LlmReply> {
    this.calls++;
    const fields = (req.schema as { properties?: object } | undefined)?.properties ?? {};
    const say = (o: unknown): LlmReply => ({ text: JSON.stringify(o), usage: { input: 10, output: 5 }, model: 'story' });
    if ('verdicts' in fields) {
      const past = [...req.prompt.matchAll(/^- (d\d+): (.*)$/gm)].map((m) => ({ id: m[1]!, text: m[2]! }));
      const asks = /how late new prices can show in search/.test(req.prompt);
      return say({ verdicts: past.map((p) => {
        const same = asks && /Chosen: (Shorten to 1 hour|Keep 24 hours)/.test(p.text);
        return { id: p.id, about: same ? 'same' : 'other', new_fact: '', changes_choice: 'no', why: same ? 'The same choice about search prices.' : 'Another matter.' };
      }) });
    }
    if ('waiting' in fields) {
      const refund = /31 orders/.test(req.prompt.split('Questions already waiting')[0]!);
      return say({ waiting: [...req.prompt.matchAll(/^- (d\d+): (.*)$/gm)].map((m) => ({ id: m[1]!, about: refund && /31 orders/.test(m[2]!) ? 'same' : 'other', new_fact: '', changes_choice: 'no', why: refund && /31 orders/.test(m[2]!) ? 'Both ask whether the 31 orders get the difference back.' : 'Another matter.' })) });
    }
    if ('blockedIfLate' in fields) throw new LlmError('not_recorded', 'no plain version');
    const words = ['canary', 'p95', 'blast radius'].filter((w) => req.prompt.toLowerCase().split('answer').at(-1)!.includes(w));
    return say({ cause: 'unfamiliar_words', words: words.length ? words : ['p95'], reason: 'Words Mina did not know.' });
  }
}
