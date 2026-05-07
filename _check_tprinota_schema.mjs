import { executarSQL } from './sankhya-api.js';

const sql = `
SELECT COLUMN_NAME
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_NAME='TPRINOTA'
ORDER BY ORDINAL_POSITION
`;

const r = await executarSQL(sql);
console.log(JSON.stringify(r.registros || [], null, 2));
