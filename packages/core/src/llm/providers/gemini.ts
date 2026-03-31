import type { ILLMProvider, LLMMessage, LLMOptions, LLMResponse, ProviderConfig } from '../../types/index.js';

export class GeminiProvider implements ILLMProvider {
  readonly name = 'gemini';
  readonly defaultModel = 'gemini-2.5-flash';

  private config: ProviderConfig;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  async complete(messages: LLMMessage[], options?: LLMOptions): Promise<LLMResponse> {
    const apiKey = this.config.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('Gemini API 키가 설정되지 않았습니다. GEMINI_API_KEY 환경변수를 설정하세요.');

    const model = options?.model ?? this.config.defaultModel ?? this.defaultModel;
    const baseUrl = this.config.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta';
    const url = `${baseUrl}/models/${model}:generateContent?key=${apiKey}`;

    // system 메시지 분리
    const systemParts = messages
      .filter((m) => m.role === 'system')
      .map((m) => ({ text: m.content }));

    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const body: any = {
      contents,
      generationConfig: {
        temperature: options?.temperature ?? 0.7,
        maxOutputTokens: options?.maxTokens ?? 65536,
      },
    };

    if (systemParts.length > 0) {
      body.systemInstruction = { parts: systemParts };
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API 오류 (${response.status}): ${errText}`);
    }

    const data = await response.json() as any;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const content = parts.map((p: any) => p.text ?? '').join('');
    const usage = data.usageMetadata;

    return {
      content,
      model,
      usage: {
        promptTokens: usage?.promptTokenCount ?? 0,
        completionTokens: usage?.candidatesTokenCount ?? 0,
        totalTokens: usage?.totalTokenCount ?? 0,
      },
    };
  }

  async *completeStream(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<string> {
    const apiKey = this.config.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('Gemini API 키가 설정되지 않았습니다. GEMINI_API_KEY 환경변수를 설정하세요.');

    const model = options?.model ?? this.config.defaultModel ?? this.defaultModel;
    const baseUrl = this.config.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta';
    const url = `${baseUrl}/models/${model}:streamGenerateContent?alt=sse&key=${apiKey}`;

    const systemParts = messages
      .filter((m) => m.role === 'system')
      .map((m) => ({ text: m.content }));

    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const body: any = {
      contents,
      generationConfig: {
        temperature: options?.temperature ?? 0.7,
        maxOutputTokens: options?.maxTokens ?? 65536,
      },
    };

    if (systemParts.length > 0) {
      body.systemInstruction = { parts: systemParts };
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API 스트리밍 오류 (${response.status}): ${errText}`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('스트리밍 응답을 읽을 수 없습니다');

    const decoder = new TextDecoder();
    let buffer = '';

    const processLines = function* (lines: string[]) {
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const jsonStr = line.slice(6).trim();
        if (!jsonStr || jsonStr === '[DONE]') continue;
        try {
          const chunk = JSON.parse(jsonStr);
          const parts = chunk.candidates?.[0]?.content?.parts ?? [];
          const text = parts.map((p: any) => p.text ?? '').join('');
          if (text) yield text;
        } catch { /* skip malformed chunks */ }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        // 버퍼에 남은 마지막 데이터 처리
        if (buffer.trim()) {
          yield* processLines(buffer.split('\n'));
        }
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      yield* processLines(lines);
    }
  }

  async isAvailable(): Promise<boolean> {
    return !!(this.config.apiKey ?? process.env.GEMINI_API_KEY);
  }
}
