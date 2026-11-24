import type { Principal } from "@northgate/platform-identity";
import type { OutboxService } from "@northgate/platform-jobs";
import type { PerformanceDeps } from "./common.js";
import { Core } from "./core.js";
import { PerformanceCycles } from "./cycles.js";
import { PerformanceLibrary } from "./library.js";
import { PerformanceScorecards } from "./scorecards.js";

/**
 * KPI scorecards (BRS addendum A1, decisions D304-D311). One service for the API: the library (scales, KPIs, templates), cycles and
 * the scorecard flow. Has no link to payroll (D307): this package may not import @northgate/platform-payroll.
 */
export class PerformanceService {
  readonly library: PerformanceLibrary;
  readonly cycles: PerformanceCycles;
  readonly scorecards: PerformanceScorecards;

  constructor(d: PerformanceDeps) {
    const core = new Core(d);
    this.library = new PerformanceLibrary(d);
    this.cycles = new PerformanceCycles(core, this.library);
    this.scorecards = new PerformanceScorecards(core, this.cycles);
  }

  register(outbox: OutboxService): void {
    this.scorecards.register(outbox);
  }

  // library
  listScales = (t: string, p: Principal) => this.library.listScales(t, p);
  createScale = (t: string, p: Principal, i: unknown) => this.library.createScale(t, p, i);
  updateScale = (t: string, p: Principal, id: string, i: unknown) => this.library.updateScale(t, p, id, i);
  listKpis = (t: string, p: Principal) => this.library.listKpis(t, p);
  createKpi = (t: string, p: Principal, i: unknown) => this.library.createKpi(t, p, i);
  updateKpi = (t: string, p: Principal, id: string, i: unknown) => this.library.updateKpi(t, p, id, i);
  listTemplates = (t: string, p: Principal) => this.library.listTemplates(t, p);
  createTemplate = (t: string, p: Principal, i: unknown) => this.library.createTemplate(t, p, i);
  updateTemplate = (t: string, p: Principal, id: string, i: unknown) => this.library.updateTemplate(t, p, id, i);

  // cycles
  listCycles = (t: string, p: Principal) => this.cycles.list(t, p);
  getCycle = (t: string, p: Principal, id: string) => this.cycles.get(t, p, id);
  createCycle = (t: string, p: Principal, i: unknown) => this.cycles.create(t, p, i);
  updateCycle = (t: string, p: Principal, id: string, i: unknown) => this.cycles.update(t, p, id, i);
  openGoalSetting = (t: string, p: Principal, id: string) => this.cycles.openGoalSetting(t, p, id);
  addNewlyEligible = (t: string, p: Principal, id: string) => this.cycles.addNewlyEligible(t, p, id);
  startCycle = (t: string, p: Principal, id: string) => this.cycles.start(t, p, id);
  openAssessment = (t: string, p: Principal, id: string) => this.cycles.openAssessment(t, p, id);
  closeCycle = (t: string, p: Principal, id: string) => this.cycles.close(t, p, id);
  cancelCycle = (t: string, p: Principal, id: string, i: unknown) => this.cycles.cancel(t, p, id, i);
  report = (t: string, p: Principal, id: string) => this.cycles.report(t, p, id);
  exportCsv = (t: string, p: Principal, id: string) => this.cycles.exportCsv(t, p, id);
  sweep = (t: string) => this.cycles.sweep(t);
  sweepAll = () => this.cycles.sweepAll();

  // scorecards
  setupWorkflows = (t: string, p: Principal) => this.scorecards.setupWorkflows(t, p);
  listScorecards = (t: string, p: Principal, q: { view?: unknown; cycleId?: unknown; status?: unknown }) => this.scorecards.list(t, p, q);
  getScorecard = (t: string, p: Principal, id: string) => this.scorecards.get(t, p, id);
  addItem = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.addItem(t, p, id, i);
  updateItem = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.updateItem(t, p, id, i);
  removeItem = (t: string, p: Principal, id: string) => this.scorecards.removeItem(t, p, id);
  submitGoals = (t: string, p: Principal, id: string) => this.scorecards.submitGoals(t, p, id);
  reviseGoals = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.reviseGoals(t, p, id, i);
  addCheckIn = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.addCheckIn(t, p, id, i);
  saveSelf = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.saveSelf(t, p, id, i);
  submitSelf = (t: string, p: Principal, id: string) => this.scorecards.submitSelf(t, p, id);
  setSelfEvalRequired = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.setSelfEvalRequired(t, p, id, i);
  waiveSelf = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.waiveSelf(t, p, id, i);
  returnToEmployee = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.returnToEmployee(t, p, id, i);
  sendToManager = (t: string, p: Principal, i: unknown) => this.scorecards.sendToManager(t, p, i);
  setReviewer = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.setReviewer(t, p, id, i);
  saveManager = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.saveManager(t, p, id, i);
  submitManager = (t: string, p: Principal, id: string) => this.scorecards.submitManager(t, p, id);
  returnToManager = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.returnToManager(t, p, id, i);
  finalize = (t: string, p: Principal, i: unknown) => this.scorecards.finalize(t, p, i);
  acknowledge = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.acknowledge(t, p, id, i);
  withdraw = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.withdraw(t, p, id, i);
  requestReopen = (t: string, p: Principal, id: string, i: unknown) => this.scorecards.requestReopen(t, p, id, i);
  attachFile = (t: string, p: Principal, itemId: string, i: unknown) => this.scorecards.attachFile(t, p, itemId, i);
  downloadFile = (t: string, p: Principal, fileId: string) => this.scorecards.downloadFile(t, p, fileId);
}
