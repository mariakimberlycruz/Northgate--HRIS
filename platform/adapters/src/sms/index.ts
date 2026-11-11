export type SmsProvider = "none";

export interface SmsAdapter {
  send(to: string, text: string): Promise<void>;
}
