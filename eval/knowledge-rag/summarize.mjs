import { readFile } from "node:fs/promises";

const data = JSON.parse(await readFile(process.argv[2], "utf8"));
const latestAnswers = new Map();
for (const file of process.argv.slice(3)) {
  for (const line of (await readFile(file, "utf8")).split("\n").filter(Boolean)) {
    const row = JSON.parse(line);
    latestAnswers.set(`${row.set}/${row.id}`, row);
  }
}
const answers = [...latestAnswers.values()];
// Diagnostic replay: if missing, reserve one of the four places for BM25's first hit.
function replay(row) {
  const top = row.methods.hybrid.top.slice();
  const best = row.methods.bm25.top[0];
  if (best && !top.some(c => c.id === best.id)) top.splice(3, 1, best);
  return row.gold.every(group => group.some(({doc,start,end}) => {
    let until = start;
    for (const c of top.filter(c=>c.doc===doc).sort((a,b)=>a.start-b.start)) {
      if (c.start > until) break;
      until = Math.max(until, c.end);
    }
    return until >= end;
  }));
}
for (const [name, {rows}] of Object.entries(data.sets)) {
  for (const suite of new Set(rows.map(q => q.suite))) {
    const group = rows.filter(q => q.suite === suite);
    const pos = group.filter(q => q.answerable), neg = group.filter(q => !q.answerable);
    const summary = {};
    for (const m of ["bm25", "hybrid"]) {
      const results = pos.map(q=>q.methods[m]);
      summary[m] = {at1:results.filter(r=>r.first===1).length,at4:results.filter(r=>r.first>0).length,
        partial:pos.filter(q=>q.methods[m].covered>0 && q.methods[m].covered<q.gold.length).length,
        pool:pos.filter(q=>q.methods[m].candidateCovered===q.gold.length).length,
        negativeWithResults:neg.filter(q=>q.methods[m].retrievalAvailable ?? q.methods[m].admitted).length};
    }
    console.log(JSON.stringify({set:name,suite,positive:pos.length,negative:neg.length,...summary,
      reserveFirstBm25:pos.filter(replay).length}));
    const ids = new Set(group.map(row => row.id));
    const generated = answers.filter(row => row.set === name && ids.has(row.id));
    if (generated.length) {
      const positive = generated.filter(row => row.answerable);
      const negative = generated.filter(row => !row.answerable);
      const durations = generated.map(row => row.elapsedMs).sort((a, b) => a - b);
      console.log(JSON.stringify({set:name,suite,generation:{
        total:generated.length, positive:positive.length, negative:negative.length,
        completeEvidence:positive.filter(row => row.finalEvidence?.covered === row.finalEvidence?.required && row.finalEvidence?.required > 0).length,
        sufficient:positive.filter(row => row.reply?.status === "sufficient").length,
        partial:positive.filter(row => row.reply?.status === "partial").length,
        insufficient:positive.filter(row => row.reply?.status === "insufficient").length,
        negativeStatuses:negative.map(row => ({id:row.id,status:row.reply?.status || "error"})),
        supplementary:generated.filter(row => row.reply?.retrieval).length,
        supplementaryErrors:generated.filter(row => row.reply?.retrieval?.error).length,
        errors:generated.filter(row => row.error).length,
        medianMs:durations[Math.floor(durations.length / 2)], maxMs:durations.at(-1),
      }}));
    }
  }
}
