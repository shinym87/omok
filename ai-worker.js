'use strict';
// AI 계산 전용 작업 스레드. 서버(server.js)가 판을 보내면 둘 자리를 계산해 돌려준다.
const { parentPort } = require('worker_threads');
const AI = require('./ai.js');

parentPort.on('message', (job) => {
  let result;
  try {
    result = AI.chooseMove(job.board, job.color, job.rules, job.level);
  } catch (e) {
    result = { move: null, error: e.message };
  }
  parentPort.postMessage({ id: job.id, ...result });
});
