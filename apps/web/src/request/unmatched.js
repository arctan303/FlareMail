export { unmatchedList, unmatchedDetail, unmatchedDelete, unmatchedGetPolicy, unmatchedSetPolicy } from './index.js';
import http from '@/axios/index.js';
export const unmatchedPromote = (unmatchedId) => http.post('/unmatched/promote', { unmatchedId }, { noMsg: true });
