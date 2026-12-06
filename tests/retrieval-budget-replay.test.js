'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {calibrationFixture}=require('../scripts/fixtures/retrieval-calibration');
const {replayBudgetProfiles}=require('../scripts/replay-retrieval-budgets');

test('Budget replay recovers versioned HTML and PDF references at the expected depths',async()=>{
 const report=await replayBudgetProfiles(await calibrationFixture());
 assert.match(report.catalog_revision,/^[a-f0-9]{64}$/);
 assert.equal(report.ranked_candidates,36);
 const [shallow,medium,deep,shortTime,longTime,narrowPool,widePool]=report.runs;
 assert.deepEqual([shallow,medium,deep].map(run=>run.references_recovered),[1,2,3]);
 assert.equal(shallow.results[1].status,'NOT_SELECTED_FOR_READ');
 assert.equal(report.references[1].page,12);
 assert.equal(medium.results[1].batch,2);
 assert.match(medium.results[1].passage_sha256,/^[a-f0-9]{64}$/);
 assert.deepEqual(deep.batches.map(batch=>batch.inspected),[12,12,12]);
 assert.equal(shortTime.references_recovered,longTime.references_recovered);
 assert.equal(narrowPool.results[2].status,'OUTSIDE_CANDIDATE_POOL');
 assert.equal(widePool.references_recovered,3);
 assert.ok(report.references.every(ref=>ref.text===undefined));
});

test('Budget replay rejects a match when its approved version or original bytes do not match the reference',async()=>{
 const input=await calibrationFixture();
 input.references[0].source_signature='0'.repeat(64);
 input.references[1].original_file_sha256='0'.repeat(64);
 const report=await replayBudgetProfiles(input);
 const deep=report.runs.find(run=>run.reads===36&&run.candidate_pool_limit===60);
 assert.deepEqual(deep.results.map(ref=>ref.status),['APPROVED_VERSION_MISMATCH','FILE_HASH_MISMATCH','RECOVERED']);
});
