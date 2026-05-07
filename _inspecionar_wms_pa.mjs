import { executarSQL } from './sankhya-api.js';

async function main() {
    const q1 = await executarSQL(`
        SELECT TOP 10
            CODEMP,
            CODPROD,
            DESCRPROD,
            CODLOCAL,
            CODEND,
            ENDERECO,
            CONTROLE,
            ESTOQUEVOLPAD,
            ESTDISPVOLPAD,
            ESTOQUE,
            ESTDISP
        FROM VGWEST
        WHERE CODEMP = 2
          AND ISNULL(CONTROLE, ' ') <> '#EXPLOTESEP'
          AND ISNULL(ESTOQUEVOLPAD, 0) <> 0
        ORDER BY CODPROD, CODEND
    `);

    const q2 = await executarSQL(`
        SELECT
            COUNT(*) AS QTDE_LINHAS,
            COUNT(DISTINCT CODPROD) AS QTDE_PRODUTOS,
            SUM(ISNULL(ESTOQUEVOLPAD, 0)) AS SALDO_TOTAL_VOLPAD,
            SUM(ISNULL(ESTDISPVOLPAD, 0)) AS SALDO_DISPONIVEL_VOLPAD
        FROM VGWEST
        WHERE CODEMP = 2
          AND ISNULL(CONTROLE, ' ') <> '#EXPLOTESEP'
          AND ISNULL(ESTOQUEVOLPAD, 0) <> 0
    `);

    console.log('=== VGWEST amostra ===');
    console.log(JSON.stringify(q1.registros || [], null, 2));
    console.log('=== VGWEST resumo ===');
    console.log(JSON.stringify(q2.registros || [], null, 2));
}

main().catch((e) => {
    console.error('Erro:', e.message);
    process.exit(1);
});
