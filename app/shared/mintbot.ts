export interface MintBotProfile {
  name: string;
  avatar: string | null;
  web: boolean;
}

export interface MintBotMessage {
  role: "user" | "assistant";
  text: string;
}

export interface MintBotDestination {
  projectId: string;
  sessionId: string;
}

export interface MintBotView {
  profile: MintBotProfile;
  target: { projectId: string; project: string; session: string | null; sessions: { id: string; title: string }[] } | null;
  messages: MintBotMessage[];
  busy: boolean;
  draft: string;
  researchAvailable: boolean;
}

export interface MintBotApi {
  profile(): Promise<MintBotProfile>;
  saveProfile(name: string, web: boolean): Promise<MintBotProfile>;
  chooseAvatar(): Promise<MintBotProfile>;
  resetAvatar(): Promise<MintBotProfile>;
  open(sessionId?: string): Promise<void>;
  view(): Promise<MintBotView>;
  send(text: string, destination?: MintBotDestination): Promise<void>;
  onDraft(listener: (draft: string) => void): () => void;
  onChange(listener: () => void): () => void;
}
