import { executarSQL } from './sankhya-api.js';

async function run(label, sql) {
    try {
        const r = await executarSQL(sql);
        console.log(`\n=== ${label} (${(r.registros || []).length} linhas) ===`);
        console.log(JSON.stringify(r.registros || [], null, 2));
    } catch (e) {
        console.log(`\n=== ${label} ERRO ===`);
        console.log(e.message);
    }
}

async function main() {
    await run(
        'TGFEST colunas',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='TGFEST' ORDER BY ORDINAL_POSITION"
    );

    await run(
        'TPRIPA colunas',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='TPRIPA' ORDER BY ORDINAL_POSITION"
    );

    await run(
        'TGWEST colunas',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='TGWEST' ORDER BY ORDINAL_POSITION"
    );

    await run(
        'TGWEND colunas',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='TGWEND' ORDER BY ORDINAL_POSITION"
    );

    await run(
        'Saldo PA local 103 (amostra)',
        "SELECT TOP 30 CODEMP, CODLOCAL, CODPROD, CONTROLE, ESTOQUE, RESERVADO FROM TGFEST WHERE CODEMP = 2 AND CODLOCAL = 103 AND ESTOQUE > 0 ORDER BY CODPROD"
    );

    await run(
        'Saldo PA WMS (amostra)',
        "SELECT TOP 30 W.CODEMP, W.CODPROD, W.CODEND, EN.ENDERECO, EN.DESCREND, W.ESTOQUE, W.DTVAL FROM TGWEST W LEFT JOIN TGWEND EN ON EN.CODEND = W.CODEND WHERE W.CODEMP = 2 AND W.ESTOQUE > 0 ORDER BY W.CODPROD"
    );

    await run(
        'WMS por CODLOCAL (distribuicao)',
        "SELECT EN.CODLOCAL, COUNT(*) AS QTD_LINHAS, SUM(ISNULL(W.ESTOQUE,0)) AS ESTOQUE_TOTAL FROM TGWEST W LEFT JOIN TGWEND EN ON EN.CODEND = W.CODEND WHERE W.CODEMP = 2 AND W.ESTOQUE > 0 GROUP BY EN.CODLOCAL ORDER BY QTD_LINHAS DESC"
    );

    await run(
        'WMS sem CODLOCAL definido (amostra)',
        "SELECT TOP 30 W.CODEMP, W.CODPROD, W.CODEND, EN.CODLOCAL, EN.ENDERECO, EN.DESCREND, W.ESTOQUE FROM TGWEST W LEFT JOIN TGWEND EN ON EN.CODEND = W.CODEND WHERE W.CODEMP = 2 AND W.ESTOQUE > 0 AND EN.CODLOCAL IS NULL ORDER BY W.CODPROD"
    );

    await run(
        'OP x PA (amostra)',
        "SELECT TOP 30 P.IDIPROC, PA.CODPRODPA, PA.NROLOTE, PA.QTDPRODUZIR, PA.CONCLUIDO, PA.DTFAB, PA.DTVAL FROM TPRIPROC P JOIN TPRIPA PA ON PA.IDIPROC = P.IDIPROC ORDER BY P.IDIPROC DESC"
    );
}

main().catch(e => {
    console.error('Erro fatal:', e.message);
    process.exit(1);
});