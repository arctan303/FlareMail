export {
    accountList,
    accountAdd,
    accountSetName,
    accountDelete,
    accountSetAllReceive,
    accountSetForward,
    accountSetAsTop,
    accountSetDefaultSend,
    accountGetDefaultSend
} from './index.js';
import http from '@/axios/index.js';
export const accountSetSignature = (accountId, signature) => http.put('/account/signature', { accountId, signature }, { noMsg: true });
