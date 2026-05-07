import { executarSQL } from './sankhya-api.js';

async function safeQuery(label, sql) {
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
    await safeQuery(
        'Tabelas TDD/TSI',
        "SELECT TOP 300 TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' AND (TABLE_NAME LIKE 'TDD%' OR TABLE_NAME LIKE 'TSI%') ORDER BY TABLE_NAME"
    );

    await safeQuery(
        'Colunas de TPRINOTA',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'TPRINOTA' ORDER BY ORDINAL_POSITION"
    );

    await safeQuery(
        'Colunas TDDINS',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'TDDINS' ORDER BY ORDINAL_POSITION"
    );

    await safeQuery(
        'Colunas TDDTAB',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'TDDTAB' ORDER BY ORDINAL_POSITION"
    );

    await safeQuery(
        'Colunas TDDCAM',
        "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'TDDCAM' ORDER BY ORDINAL_POSITION"
    );

    await safeQuery(
        'TDDINS linhas sobre TPRINOTA',
        "SELECT TOP 50 * FROM TDDINS WHERE CAST(TDDINS AS VARCHAR(MAX)) LIKE '%TPRINOTA%'"
    );

    await safeQuery(
        'TDDTAB linhas sobre TPRINOTA',
        "SELECT TOP 50 * FROM TDDTAB WHERE CAST(TDDTAB AS VARCHAR(MAX)) LIKE '%TPRINOTA%'"
    );

    await safeQuery(
        'TDDCAM linhas sobre TPRINOTA',
        "SELECT TOP 50 * FROM TDDCAM WHERE NOMETAB = 'TPRINOTA'"
    );

    await safeQuery(
        'TDDINS instancias TPRINOTA',
        "SELECT TOP 100 NUINSTANCIA, NOMETAB, NOMEINSTANCIA, DESCRINSTANCIA, RAIZ, FILTRO, ATIVO, RESOURCEID, DEFINICAOINST, DOMAIN FROM TDDINS WHERE NOMETAB = 'TPRINOTA' ORDER BY NOMEINSTANCIA"
    );
}

main().catch(e => {
    console.error('Erro fatal:', e.message);
    process.exit(1);
});