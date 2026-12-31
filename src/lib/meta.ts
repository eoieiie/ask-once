// META-01: cards and final answers must not contain the agent's inner talk.
const META = [
  /\bas an ai\b/i, /\blet me\b/i, /\bsession limit\b/i, /\bi'?ve used \d+%/i, /\bcontext window\b/i,
  /세션\s*제한/, /다음과\s*같이\s*작성했습니다/, /제가\s*(생각하기에|판단하기에)/, /토큰(이|을)?\s*(다|거의)\s*(썼|사용)/,
];

export function findMeta(text: string): string[] {
  return META.filter((re) => re.test(text)).map((re) => re.source);
}
