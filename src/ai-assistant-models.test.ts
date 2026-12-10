import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import {
  AI_MODEL_OPTIONS,
  buildStreamParams,
  consumeReplyStream,
  DEFAULT_AI_MODEL,
  describeAIError,
  RefusalError,
  resolveModelId,
  scrubSecrets,
  SERVER_FALLBACK_BETA,
} from './ai-assistant-models';

type StreamEvent = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;

async function* events(list: unknown[]): AsyncGenerator<StreamEvent> {
  for (const e of list) yield e as StreamEvent;
}

const headers = () => new Headers({ 'request-id': 'req_test' });

function apiError(status: number, type: string, message = 'detail') {
  return Anthropic.APIError.generate(
    status,
    { type: 'error', error: { type, message } },
    undefined,
    headers(),
  );
}

describe('resolveModelId', () => {
  it('falls back to the default for unset, empty or non-string values', () => {
    expect(resolveModelId(undefined)).toBe(DEFAULT_AI_MODEL);
    expect(resolveModelId('')).toBe(DEFAULT_AI_MODEL);
    expect(resolveModelId('   ')).toBe(DEFAULT_AI_MODEL);
    expect(resolveModelId(42)).toBe(DEFAULT_AI_MODEL);
  });

  it('honours a listed model and a free-text override, trimmed', () => {
    expect(resolveModelId('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(resolveModelId('  my-custom-model \n')).toBe('my-custom-model');
  });

  it('the default is one of the listed models (the settings list shows it)', () => {
    expect(AI_MODEL_OPTIONS.map((m) => m.id)).toContain(DEFAULT_AI_MODEL);
  });
});

describe('buildStreamParams', () => {
  const turns = [{ role: 'user' as const, content: 'explain this' }];

  it('default model: streaming, low effort, no fallback (Haiku has none)', () => {
    const p = buildStreamParams(DEFAULT_AI_MODEL, turns);
    expect(p.model).toBe(DEFAULT_AI_MODEL);
    expect(p.stream).toBe(true);
    expect(p.messages).toEqual(turns);
    expect(p.output_config).toEqual({ effort: 'low' });
    expect(p.fallbacks).toBeUndefined();
    expect(p.betas).toBeUndefined();
  });

  it('Sonnet and Opus get the server-side refusal fallback with its beta', () => {
    for (const id of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
      const p = buildStreamParams(id, turns);
      expect(p.fallbacks).toBe('default');
      expect(p.betas).toEqual([SERVER_FALLBACK_BETA]);
      expect(p.output_config).toEqual({ effort: 'low' });
    }
  });

  it('an unknown (free-text) model gets a plain request', () => {
    const p = buildStreamParams('claude-haiku-4-5', turns);
    expect(p.model).toBe('claude-haiku-4-5');
    expect(p.output_config).toBeUndefined();
    expect(p.fallbacks).toBeUndefined();
    expect(p.betas).toBeUndefined();
    // No sampling parameters: current models reject non-default values.
    expect(p).not.toHaveProperty('temperature');
  });
});

describe('describeAIError', () => {
  const model = 'claude-3-7-sonnet-20250219';

  it('a retired or unknown model (404) names the model and where to change it', () => {
    const msg = describeAIError(apiError(404, 'not_found_error', `model: ${model}`), model);
    expect(msg).toContain(`"${model}"`);
    expect(msg).toMatch(/retired/);
    // The tray's Settings submenu: the switcher's own Settings has no such tab.
    expect(msg).toMatch(/tray menu → Settings → AI Assistant Settings/);
  });

  it('a bad key (401) points at the API key setting', () => {
    expect(describeAIError(apiError(401, 'authentication_error'), model)).toMatch(
      /API key was rejected.*tray menu → Settings → API Key Settings/,
    );
  });

  it('overloaded: HTTP 529 and a mid-stream error event (no status) read the same', () => {
    const http = describeAIError(apiError(529, 'overloaded_error'), model);
    // What the SDK throws for an `event: error` inside a stream
    const midStream = new Anthropic.APIError(
      undefined,
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
      undefined,
      headers(),
      'overloaded_error',
    );
    expect(http).toMatch(/overloaded/);
    expect(describeAIError(midStream, model)).toBe(http);
  });

  it('rate limit and 400 include the API detail; other 5xx are temporary', () => {
    expect(describeAIError(apiError(429, 'rate_limit_error', 'slow down'), model)).toMatch(
      /Rate limited.*\(slow down\)/,
    );
    expect(
      describeAIError(apiError(400, 'invalid_request_error', 'credit balance too low'), model),
    ).toMatch(/rejected the request.*credit balance too low/);
    expect(describeAIError(apiError(500, 'api_error'), model)).toMatch(/temporary error/);
  });

  it('connection failures and unknown throwables get their own wording', () => {
    expect(describeAIError(new Anthropic.APIConnectionError({}), model)).toMatch(
      /Could not reach/,
    );
    expect(describeAIError(new Anthropic.APIConnectionTimeoutError(), model)).toMatch(
      /timed out/,
    );
    expect(describeAIError(new TypeError('boom'), model)).toMatch(/Unexpected error/);
  });

  it('never passes a key-shaped string from the API detail through to the UI', () => {
    const leaked = 'sk-ant-api03-AbC_def-123';
    const msg = describeAIError(apiError(400, 'invalid_request_error', `bad key ${leaked}`), model);
    expect(msg).not.toContain(leaked);
    expect(scrubSecrets(`x ${leaked} y`)).toBe('x sk-ant-… y');
  });
});

describe('consumeReplyStream', () => {
  it('forwards only text deltas, skipping thinking and fallback blocks', async () => {
    const seen: string[] = [];
    const text = await consumeReplyStream(
      events([
        { type: 'message_start', message: {} },
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' world' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_details: null }, usage: {} },
        { type: 'message_stop' },
      ]),
      (t) => seen.push(t),
    );
    expect(text).toBe('Hello world');
    expect(seen).toEqual(['Hello', ' world']);
  });

  it('a refusal stop reason throws a RefusalError naming the category', async () => {
    const run = consumeReplyStream(
      events([
        { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: null } }, usage: {} },
      ]),
      () => undefined,
    );
    await expect(run).rejects.toBeInstanceOf(RefusalError);
    await expect(run).rejects.toThrow(/declined.*cyber/);
  });
});
