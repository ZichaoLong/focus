import type { FocusUpdateStatus } from '../src/focus/types';
import { afterEach, beforeEach, vi } from 'vitest';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear() { values.clear(); },
    getItem(key: string) { return values.get(key) ?? null; },
    key(index: number) { return [...values.keys()].at(index) ?? null; },
    removeItem(key: string) { values.delete(key); },
    setItem(key: string, value: string) { values.set(key, value); },
  };
}

export function updateStatus(
  state: FocusUpdateStatus['state'],
  target: FocusUpdateStatus['target'] = state === 'idle' ? '' : 'main',
): FocusUpdateStatus {
  const operationId = state === 'idle' ? '' : 'b'.repeat(32);
  return {
    source: { url: 'https://example.com/focus.git', branch: 'main' },
    operation_source: target === 'main'
      ? { url: 'https://example.com/focus.git', branch: 'main' }
      : null,
    operation_id: operationId,
    target,
    state,
    requested_commit: '',
    resolved_commit: '',
    message: state === 'checking' ? 'Preparing source and dependencies' : '',
    error: '',
    preflight: {}, check_result: null, staging_bytes: null,
    updated_at: 1,
    restart_required: state === 'applying',
    installation_started: false,
    phase: state === 'idle'
      ? 'idle'
      : state === 'checking'
        ? 'starting'
        : state === 'applying'
          ? 'apply_validate'
          : state,
    phase_started_at: 1,
    last_progress_at: 1,
    progress: null,
  };
}

export const DOCUMENT_RECEIPT = 'a'.repeat(64);

export const meta = {
  product: 'Focus',
  instance: 'default',
  web_display_name: 'Focus Web',
  runtime_identity: {
    focus_version: '5.0.0',
    installed_build: {
      version: '5.0.0',
      channel: 'stable',
      build_id: 'build-1',
      source_revision: 'a'.repeat(40),
    },
    codex_app_server: { user_agent: 'codex_cli_rs/0.146.0' },
  },
  csrf_token: 'csrf-1',
  runtime_epoch: 'epoch-1',
  revision: 0,
  default_working_dir: '/work',
  models: [],
  writer_profile: {
    selected_thread_id: '',
    working_dir: '/work',
    scope_generation: 1,
  },
  next_turn_settings: {
    generation: 1,
    model: '',
    reasoning_effort: '',
    approval_policy: 'never',
    permissions_profile_id: ':danger-full-access',
  },
  approval_policies: ['never'],
  permissions_profiles: [{ id: ':danger-full-access', label: 'Full Access' }],
  capabilities: {
    prompt: true,
    new_thread: true,
    interrupt: true,
    approvals: true,
    questions: true,
    markdown: true,
    katex: true,
    mermaid: true,
    file_preview: false,
    terminal: false,
    attachments: false,
    prompt_queue: false,
    durable_event_cursor: false,
    bounded_history: true,
    history_search: false,
    tool_detail: true,
    steer: true,
  },
  unknown_lifecycle_mutations: [],
};

export function registration(
  clientId = 'web-1',
  documentToken = 'document-token-1',
  duplicate = false,
  intentGenerationFloor = 0,
) {
  return {
    client_id: clientId,
    document_token: documentToken,
    document_receipt: DOCUMENT_RECEIPT,
    duplicate,
    intent_generation_floor: intentGenerationFloor,
    csrf_token: 'csrf-1',
    runtime_epoch: 'epoch-1',
    revision: 0,
  };
}

export const bootstrap = {
  authenticated: true,
  csrf_token: 'csrf-1',
  expires_at: 1000,
  runtime_epoch: 'epoch-1',
  revision: 0,
};

export function installFocusApiTestHooks(): void {
  beforeEach(() => {
    const replaceState = vi.fn();
    vi.stubGlobal('sessionStorage', memoryStorage());
    vi.stubGlobal('history', { state: null, replaceState });
    vi.stubGlobal('window', {
      location: {
        hash: '#token=bootstrap-1',
        pathname: '/',
        search: '',
        protocol: 'http:',
        host: '127.0.0.1:8766',
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}
