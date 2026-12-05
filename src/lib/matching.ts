import { demoPrompts } from "@/lib/demo-content";

type DemoPrompt = (typeof demoPrompts)[number];
type DemoAnswer = DemoPrompt["answers"][number];

export function normalizeAnswer(input: string) {
  return input
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ");
}

function editDistance(left: string, right: string) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];

    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitutionCost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      current[rightIndex] = Math.min(
        current[rightIndex - 1] + 1,
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + substitutionCost,
      );
    }

    previous = current;
  }

  return previous[right.length];
}

export function matchAnswer<T extends { canonical: string; aliases: readonly string[] }>(
  answers: readonly T[],
  input: string,
): T | undefined {
  const normalizedInput = normalizeAnswer(input);
  const candidates = answers.map((answer) => ({
    answer,
    names: [answer.canonical, ...answer.aliases].map(normalizeAnswer),
  }));

  const exactMatch = candidates.find(({ names }) => names.includes(normalizedInput));
  if (exactMatch) return exactMatch.answer;

  let bestMatch: T | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    for (const name of candidate.names) {
      const shortestLength = Math.min(normalizedInput.length, name.length);
      const maxDistance = shortestLength < 7 ? 0 : shortestLength < 12 ? 1 : 2;

      if (
        maxDistance === 0 ||
        Math.abs(normalizedInput.length - name.length) > maxDistance
      ) {
        continue;
      }

      const distance = editDistance(normalizedInput, name);
      if (distance <= maxDistance && distance < bestDistance) {
        bestDistance = distance;
        bestMatch = candidate.answer;
      }
    }
  }

  return bestMatch;
}

export function matchDemoAnswer(prompt: DemoPrompt, input: string): DemoAnswer | undefined {
  return matchAnswer<DemoAnswer>(prompt.answers, input);
}
