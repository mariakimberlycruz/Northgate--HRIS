import { randomBytes } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";

// A password on a PDF that leaves the system (D201). The stored file is never changed: the password is put on a copy when it is
// downloaded, so a locked run's payslips keep their hash. AES-256 (PDF 2.0 standard security handler, revision 6); the owner
// password is random and thrown away, so nobody can lift the restrictions with a known owner password.

/** The payslip password: the employee number, a dash, and the birth month and day (MMDD), e.g. EMP-000123-0714. */
export function payslipPassword(employeeNo: string, birthDate: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(birthDate);
  if (!employeeNo.trim() || !m) throw new Error("A payslip password needs the employee number and the birth date.");
  return `${employeeNo.trim()}-${m[1]}${m[2]}`;
}

/** A copy of the PDF that opens only with the password. Printing and copying text stay allowed; changing the file does not. */
export async function protectPdf(bytes: Uint8Array, userPassword: string): Promise<Uint8Array> {
  if (!userPassword) throw new Error("A password is required.");
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.encrypt({
    userPassword,
    ownerPassword: randomBytes(24).toString("base64url"),
    algorithm: "AES-256",
    permissions: { printing: "highResolution", copying: true, contentAccessibility: true, modifying: false, annotating: false, fillingForms: false, documentAssembly: false },
  });
  return doc.save({ useObjectStreams: false });
}

/** The plain PDF from a password-protected one (for checks and support; a wrong password throws). */
export async function unlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { password, updateMetadata: false });
  return doc.save({ useObjectStreams: false });
}
