// RB-29 / RB-30: on AWS the object store uses the task's IAM role; long-lived access keys are optional, not required.
import { describe, expect, it } from "vitest";
import { createStorageFromSettings } from "./index.js";

const none = async (n: string): Promise<string> => {
  throw new Error(`Secret "${n}" is not set`);
};

describe("S3 credentials (RB-29)", () => {
  it("builds the S3 store without access keys, so the IAM role is used", async () => {
    await expect(createStorageFromSettings({ provider: "s3", bucket: "b", region: "ap-southeast-1" }, none)).resolves.toBeTruthy();
  });
  it("still uses keys when both are given (S3-compatible local store)", async () => {
    const keys = async (n: string) => (n === "STORAGE_ACCESS_KEY_ID" ? "AKIAFAKEFAKEFAKEFAKE" : "fake-secret");
    await expect(createStorageFromSettings({ provider: "s3", bucket: "b", region: "us-east-1", endpoint: "http://localhost:8333" }, keys)).resolves.toBeTruthy();
  });
});
