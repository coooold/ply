export interface RawHookRequest {
  ptyId: string;
  type: string;
  body: string;
}

export type HookResponse = {
  hookSpecificOutput: {
    hookEventName: 'SessionStart';
    additionalContext: string;
  };
};

export type HookHandler = (raw: RawHookRequest) => Promise<HookResponse | undefined>;

export type HookServerHandle = {
  port: number;
  token: string;
};
