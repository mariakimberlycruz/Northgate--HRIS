export interface QueueHealthAdapter {
  /** Queue depth and oldest-job age, used for P2 alerting (BRS 7.4). */
  depth(queue: string): Promise<{ waiting: number; oldestAgeSeconds: number }>;
}
