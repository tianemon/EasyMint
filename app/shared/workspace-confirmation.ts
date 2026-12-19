export const workspaceConfirmationChannels = {
  request: "workspace-confirmation:request",
  expired: "workspace-confirmation:expired",
  answer: "workspace-confirmation:answer",
} as const;

export interface WorkspaceConfirmationOptions {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string;
  permissionConfirm?: boolean;
  danger?: boolean;
}

export interface WorkspaceConfirmationRequest extends WorkspaceConfirmationOptions {
  id: string;
  expiresAt: number;
}
