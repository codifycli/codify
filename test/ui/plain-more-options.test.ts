import { describe, expect, it, vi } from 'vitest';

import { MissingParameterPrompt } from '../../src/entities/missing-parameter.js';
import { ResourceConfig } from '../../src/entities/resource-config.js';
import { ctx } from '../../src/events/context.js';
import { PlainReporter } from '../../src/ui/reporters/plain-reporter.js';

const parameter = (name: string, extra: Partial<MissingParameterPrompt> = {}): MissingParameterPrompt => ({
  path: [name], reason: 'optional', label: name, sensitive: false, type: 'string', ...extra,
});

async function ask(answers: string[]) {
  const reporter = new PlainReporter(false);
  const questions: string[] = [];
  // @ts-expect-error - private
  reporter.question = vi.fn(async (query: string) => {
    questions.push(query);
    return answers.shift() ?? '';
  });
  vi.spyOn(ctx, 'log').mockImplementation(() => {});

  const result = await reporter.promptMissingParameters([{
    resource: ResourceConfig.namedOnCommandLine('homebrew'),
    parameters: [
      parameter('formulae'),
      parameter('directory', { more: true }),
      parameter('skipCasks', { more: true, type: 'boolean', default: true }),
    ],
  }]);
  return { questions, result };
}

describe('Plain reporter: more options', () => {
  it('asks once whether to set them, and skips them when the answer is no', async () => {
    const { questions, result } = await ask(['git', '']);
    expect(questions).toEqual(['formulae (optional: press Enter to skip): ', 'Set more options for "homebrew" (2)? (y/N): ']);
    expect(result).toEqual([['git', '', '']]);
  });

  it('asks each of them when the answer is yes, with their defaults', async () => {
    const { questions, result } = await ask(['', 'y', '/opt', 'no']);
    expect(questions.at(-1)).toBe('skipCasks (yes or no, optional: press Enter to skip, default yes): ');
    expect(result).toEqual([['', '/opt', 'no']]);
  });
});
