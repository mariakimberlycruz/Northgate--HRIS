// Demo screenshots and videos only: hides names and emails that look like real people (the demo database also holds test accounts).
(() => {
  const NAMES = [/kimberly 2nd castillo/gi, /castillo, kimberly 2nd/gi, /kimberly cruz/gi, /cruz, kimberly/gi, /nathan cruz/gi, /cruz, nathan/gi,
    /kevin de leon/gi, /de leon, kevin/gi, /rosario domingo/gi, /domingo, rosario/gi, /ron ron gascon/gi, /gascon, ron ron/gi];
  const MAIL = /[A-Za-z0-9._%+-]+@(?!acme-demo\.test|company\.test)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const fix = (n) => { let t = n.nodeValue; if (!t || t.length < 4) return; let o = t.replace(MAIL, "demo.person@example.test"); for (const r of NAMES) o = o.replace(r, "Demo Person"); if (o !== t) n.nodeValue = o; };
  const walk = (root) => { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) fix(n); };
  const go = () => { new MutationObserver((ms) => { for (const m of ms) { if (m.type === "characterData") fix(m.target); else m.addedNodes.forEach((a) => (a.nodeType === 3 ? fix(a) : a.nodeType === 1 && walk(a))); } })
    .observe(document, { subtree: true, childList: true, characterData: true }); walk(document); };
  go();
})();
