To stand up this project:
1. Create a new project (e.g. "Northgate HRIS — Build").
2. Connect it to this bundle's folder (or create a Git repo named northgate-hris and copy it in).
3. The CLAUDE.md here becomes the project's instructions (auto-loaded by Claude Code), or paste it
   into the project instructions if you prefer.
4. Before starting, fill in the names in CLAUDE.md (product owner, payroll SME, labor-law reviewer,
   DPO) and red-line the assumptions in the BRS Appendix (A1 to A9).
5. Put SME material in inputs/: current payroll samples, official issuances (BIR, SSS, PhilHealth,
   Pag-IBIG, DOLE), and the golden test dataset when ready.
6. Open a chat in the project and say "Start Block 0" to begin.

Notes:
- Cloud accounts (Azure subscription, optionally AWS) are needed from Block 1. Connect cloud consoles
  as read-only sources if you want Claude to see deployment state. Project files stay the source of
  truth, the console is a data source, not storage.
- The payroll SME must be available before Block 7 and is required for Block 11.
