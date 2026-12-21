// Tagalog edition of the process diagrams (help-flows.ts): same ids, same actors, same dynamic steps; only the words differ.
// Names of screens and buttons stay in English because the screens are in English.
import type { Actor, RoleFlows } from "./help-flows";

export const ACTOR_LABEL_TL: Record<Actor, string> = { you: "Ikaw", manager: "Manager", approver: "Approver", hr: "HR", payroll: "Payroll", owner: "Owner / admin", dpo: "Data protection officer", system: "System" };

const APPROVER = "Ang nag-aapprove ay itinakda sa Approval workflows (HR). Puwedeng ang manager mo, ang HR, o isang hanay ng mga tao.";

export const ROLE_FLOWS_TL: RoleFlows[] = [
  {
    id: "employee", label: "Empleyado", blurb: "Ang ginagawa mo araw-araw: mag-clock in, humiling ng mga bagay, magbasa ng payslip, maglagay ng KPI.",
    flows: [
      { id: "clock", title: "Mag-clock in at out", goal: "Naitatala ang oras mo para sa sahod.", chapter: "clock", steps: [
        { who: "you", text: "Pindutin ang Clock in kapag nagsimula ka at ang Clock out kapag tapos ka na (web, phone o device sa opisina)." },
        { who: "system", text: "Sine-save ang punch at kinukuwenta ang late, undertime at overtime.", dynamic: "Ang shift, grace minutes at mga patakaran sa overtime mo ay itinakda ng HR (Shifts, Company settings)." },
        { who: "you", text: "May kulang o maling punch? I-file ang Fix a punch kasama ang tamang oras at dahilan." },
        { who: "approver", text: "Ina-approve o nire-reject ang pag-ayos.", dynamic: APPROVER },
        { who: "system", text: "Naa-update ang time record mo at napupunta ito sa payroll." },
      ] },
      { id: "leave", title: "Mag-request ng leave, overtime o pagbabago ng schedule", goal: "Request na pinagpasyahan ng tamang mga tao, may bakas.", chapter: "requests", steps: [
        { who: "you", text: "Requests > piliin ang uri > punan ang mga petsa at dahilan (mag-attach ng file kung hinihingi) > Send request." },
        { who: "system", text: "Sinusuri ang balance mo at ang mga patakaran, tapos ipinapadala ang request.", dynamic: "Ang mga uri ng leave, balance, minimum use at mga kailangang file ay itinakda ng HR (Leave setup)." },
        { who: "approver", text: "Nagpapasya nang isa-isa: ang unang approver, tapos ang susunod, kung mas mahaba ang hanay.", dynamic: APPROVER, or: "Na-reject: makikita mo ang dahilan. Walang nagpasya sa takdang oras: mag-e-expire ito, i-file ulit." },
        { who: "system", text: "Na-approve: naa-update ang balance at lalabas ang leave sa calendar. May notification ka sa bawat hakbang." },
      ] },
      { id: "payslip", title: "Basahin ang payslip mo", goal: "Malaman kung magkano ang sahod mo at bakit.", chapter: "payslips", steps: [
        { who: "payroll", text: "Pinapatakbo ang payroll; ibang tao ang nag-aapprove at nag-lo-lock nito." },
        { who: "system", text: "Ginagawa ang payslip mo at nagpapadala ng notification at email." },
        { who: "you", text: "Payslips > buksan ang buwan > tingnan ang breakdown, o i-download ang PDF." },
      ] },
      { id: "cert", title: "Humingi ng certificate", goal: "Certificate of Employment o iba pang dokumento.", chapter: "certs", steps: [
        { who: "you", text: "Certificates > piliin kung alin, sabihin kung para saan > Send request." },
        { who: "hr", text: "Sinusuri at inilalabas ang certificate.", dynamic: "Ang mga uri ng certificate at kung sino ang naglalabas ay itinakda ng HR (Certificate types)." },
        { who: "you", text: "Magiging Issued ang status. Pindutin ang download arrow." },
      ] },
      { id: "kpi", title: "Maglagay at magsumite ng KPI mo", goal: "Ang sarili mong mga target at resulta, sinuri ng HR at ng manager mo.", chapter: "kpi", steps: [
        { who: "you", text: "My KPIs > idagdag ang bawat target na may weight (kabuuang 100%) at target." },
        { who: "approver", text: "Ina-approve ng manager mo ang mga target.", dynamic: APPROVER },
        { who: "you", text: "Kapag nagbukas ang review, i-type ang aktwal na resulta, score na 1 hanggang 5 at comment > Submit to HR.", dynamic: "Ang HR ang pumipili ng mga petsa ng review at kung sino ang magre-rate sa sarili (KPI setup)." },
        { who: "hr", text: "Sinusuri ang mga score mo at ipinapadala sa manager mo." },
        { who: "manager", text: "Binibigyan ng score ang bawat KPI at ibinabalik sa HR." },
        { who: "hr", text: "Fina-finalize ang scorecard (naka-lock). Bubuksan mo ito at pipindutin ang Acknowledge." },
      ] },
    ],
  },
  {
    id: "manager", label: "Manager", blurb: "Lahat ng ginagawa ng empleyado, dagdag ang mga request at KPI ng team mo.",
    flows: [
      { id: "approve", title: "Magpasya sa request ng team mo", goal: "Walang naghihintay, walang nag-aapprove ng sarili niyang request.", chapter: "approvals", steps: [
        { who: "system", text: "Dumarating ang request sa Approvals inbox mo at may notification ka.", dynamic: "Napupunta ito sa iyo dahil ikaw ang nakasulat sa workflow ng kumpanya (HR ang nagtatakda nito)." },
        { who: "manager", text: "Buksan ito, basahin kung sino ang humiling, ang mga petsa o oras, ang dahilan at ang anumang file." },
        { who: "manager", text: "Approve, o Reject na may dahilan. Mawawala ka? Pumili ng delegate.", or: "Walang nagpasya sa takdang oras: mag-e-expire ang request at ifa-file ito ulit ng empleyado." },
        { who: "system", text: "Ipinapasa sa susunod na approver, o tinatapos at sinasabihan ang empleyado." },
      ] },
      { id: "teamkpi", title: "Bigyan ng score ang KPI ng team mo", goal: "Patas na review, tinatapos ng HR.", chapter: "teamkpi", steps: [
        { who: "hr", text: "Ipinapadala sa iyo ang scorecard pagkatapos suriin ang sariling score ng empleyado." },
        { who: "manager", text: "Team KPIs > buksan > bigyan ng score at comment ang bawat KPI > Submit to HR." },
        { who: "hr", text: "Fina-finalize ito. Naka-lock na ang scorecard." },
      ] },
      { id: "team", title: "Tingnan kung sino ang pumasok ngayon", goal: "Alamin ang araw ng team mo sa isang tingin.", chapter: "team", steps: [
        { who: "manager", text: "Ipinapakita ng My team kung sino ang pumasok, late, absent o naka-leave ngayon." },
        { who: "system", text: "Galing sa mga punch, leave at schedule ng mga direktang nag-uulat sa iyo lang." },
      ] },
    ],
  },
  {
    id: "hr", label: "HR", blurb: "Mga record ng empleyado, leave, shift, KPI review at approval workflow.",
    flows: [
      { id: "hire", title: "Magdagdag ng bagong empleyado", goal: "Kumpletong record at paraan para makapag-sign in.", chapter: "people", steps: [
        { who: "hr", text: "People > Employees > plus button > punan ang form > Create employee." },
        { who: "system", text: "Sine-save ang record; naka-encrypt ang mga pribadong detalye. Kung pinapayagan, nagpapadala ng imbitasyon sa email.", dynamic: "Ang owner ang pumipili kung paano puwedeng mag-sign in ang mga tao (Company settings)." },
        { who: "you", text: "Gagawa ang bagong tao ng sarili niyang password at, para sa ilang role, pangalawang code." },
        { who: "hr", text: "Ang mga pagbabago sa susunod (transfer, promotion, pag-alis) ay nase-save na may petsa; iniingatan ang lumang data." },
      ] },
      { id: "probation", title: "Mula probation hanggang regular", goal: "Walang malilimutang katapusan ng probation.", chapter: "probation", steps: [
        { who: "system", text: "Inililista ang mga taong malapit nang matapos ang probation at pinapaalalahanan ang HR at ang manager bago ang petsa ng pagtatapos." },
        { who: "hr", text: "Kinukumpirma ang desisyon at itinatala ang pagbabago sa employment history." },
      ] },
      { id: "leavesetup", title: "I-set up ang leave", goal: "Mga patakaran sa leave na tugma sa kumpanya mo.", chapter: "leaveadmin", steps: [
        { who: "hr", text: "Leave setup: mga uri ng leave, taunang credit, minimum use, pag-convert sa cash.", dynamic: "Ikaw ang magtatakda ng bawat patakaran dito. Kusang susunod dito ang mga request ng empleyado." },
        { who: "system", text: "Inilalapat ang mga patakaran sa mga balance at request, at iniingatan ang leave calendar." },
      ] },
      { id: "workflow", title: "Piliin kung sino ang nag-aapprove ng ano", goal: "Tamang mga tao ang nagpapasya sa bawat uri ng request.", chapter: "workflows", steps: [
        { who: "hr", text: "Approval workflows > piliin ang uri ng request > itakda ang hanay ng mga approver.", dynamic: "Dito ipinapasya ang approver sa lahat ng ibang diagram." },
        { who: "system", text: "Ipinapadala ang bawat bagong request sa hanay na itinakda mo." },
      ] },
      { id: "kpicycle", title: "Magpatakbo ng KPI review", goal: "Mula sa mga target hanggang sa naka-lock na scorecard.", chapter: "kpiadmin", steps: [
        { who: "hr", text: "KPI setup: idagdag ang KPI library, gumawa ng review na may mga petsa, Open assessment." },
        { who: "you", text: "Ita-type ng mga empleyado ang resulta nila at isusumite sa HR." },
        { who: "hr", text: "KPI scorecards > ipadala sa mga manager (o ibalik sa empleyado na may dahilan)." },
        { who: "manager", text: "Magbibigay ng score at isusumite pabalik." },
        { who: "hr", text: "Finalize (naka-lock) at i-export ang listahan." },
      ] },
    ],
  },
  {
    id: "payroll", label: "Payroll", blurb: "Ihanda ang pay run. Ibang tao ang mag-aapprove nito, tapos ila-lock.",
    flows: [
      { id: "setup", title: "I-set up ang sahod", goal: "Tamang mga patakaran bago ang unang run.", chapter: "setup", steps: [
        { who: "payroll", text: "Naka-set up ang pay groups, pay calendar, pay items at statutory rules.", dynamic: "Ang mga rate at bracket ng gobyerno ay data ng kumpanya/bansa, hindi nakapirmi sa system. Dapat i-verify ng payroll specialist ang bawat patakaran." },
        { who: "system", text: "Nagpapakita ng dilaw na Rules unverified bar hangga't hindi verified ang bawat patakarang ginagamit." },
      ] },
      { id: "run", title: "Magpatakbo ng payroll", goal: "Tumpak na sahod, may dalawang tao at lock.", chapter: "flow", steps: [
        { who: "payroll", text: "1 Start the run: pay group, period at pay date." },
        { who: "system", text: "2 Compute: kinukuwenta ang sahod ng lahat at inililista ang mga problema sa Needs attention.", dynamic: "Ginagamit ang pay items ng kumpanya at ang mga verified na statutory rule." },
        { who: "payroll", text: "3 Mark as reviewed na may comment." },
        { who: "approver", text: "4 Ibang tao ang nag-aapprove. Hindi kailanman maa-approve ng naghanda ang sarili niyang run." },
        { who: "approver", text: "5 Lock run: naka-freeze magpakailanman, walang mababago rito." },
        { who: "payroll", text: "6 Mark as paid, tapos Post." },
        { who: "system", text: "Ginagawa ang mga payslip at ang mga file para sa bangko at gobyerno; sinasabihan ang mga empleyado." },
      ] },
    ],
  },
  {
    id: "admin", label: "Owner / admin", blurb: "Sino ang puwedeng mag-sign in at gumawa ng ano, settings ng kumpanya, mga report at audit record.",
    flows: [
      { id: "users", title: "Mag-imbita ng user at magbigay ng role", goal: "Nakikita at nagagawa ng mga tao ang kailangan lang ng trabaho nila.", chapter: "users", steps: [
        { who: "owner", text: "Users > Invite: pangalan, work email at role." },
        { who: "system", text: "Nagpapadala ng link sa email; gagawa ang tao ng sarili niyang password.", dynamic: "Ang kumpanya mo ang gumagawa ng mga role: ikaw ang pumipili kung anong mga aksyon ang puwede sa bawat role." },
        { who: "owner", text: "Baguhin o alisin ang role kapag nagbago ang trabaho. Naitatala ang bawat pagbabago." },
      ] },
      { id: "signin", title: "Piliin kung paano mag-sign in ang mga tao", goal: "Email at password, Microsoft, Google, o pinaghalo.", chapter: "settings.choosing-how-people-sign-in", steps: [
        { who: "owner", text: "Company settings > Sign in > i-on o i-off ang Microsoft at Google.", dynamic: "Ikaw ang pipili. Hindi puwedeng patayin nang tuluyan ang pag-sign in gamit ang password." },
        { who: "system", text: "Lalabas ang mga button sa sign-in page pagkatapos i-type ang Company ID." },
      ] },
      { id: "audit", title: "Tingnan kung sino ang gumawa ng ano", goal: "Record na walang makakapag-edit.", chapter: "rulesadmin", steps: [
        { who: "system", text: "Ang bawat pagbabago at bawat pagtingin sa pribadong value ay isinusulat sa audit record." },
        { who: "owner", text: "Logs: mag-filter ayon sa tao, petsa o aksyon; mag-export kung hihingin ng auditor." },
      ] },
    ],
  },
  {
    id: "dpo", label: "Data protection officer", blurb: "Mga privacy request at ang breach register.",
    flows: [
      { id: "privacy", title: "Asikasuhin ang privacy request", goal: "Sagutin sa tamang oras ang mga tao tungkol sa sarili nilang data.", chapter: "privacy", steps: [
        { who: "you", text: "May taong humihiling na makita, iwasto o burahin ang data niya (My data, o sa email)." },
        { who: "dpo", text: "Binubuksan ang request sa Privacy, sinusuri at nagpapasya.", dynamic: "Ang mga deadline at kung ano ang dapat itago ayon sa batas ay sumusunod sa privacy settings ng kumpanya mo." },
        { who: "system", text: "Ginagawa ang export o pagbura, at isinusulat ito sa audit record." },
      ] },
      { id: "breach", title: "Itala ang data breach", goal: "Register na handa kung hihingin ng regulator.", chapter: "privacy", steps: [
        { who: "dpo", text: "Idinadagdag ang insidente sa breach register kasama ang nangyari at kung sino ang apektado." },
        { who: "system", text: "Iniingatan ang entry at ang history nito, at hindi ito mababago nang palihim." },
      ] },
    ],
  },
];
