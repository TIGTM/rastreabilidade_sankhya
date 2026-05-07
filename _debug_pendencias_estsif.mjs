import { executarSQL } from './sankhya-api.js';

async function main() {
    const q1 = await executarSQL(`
        SELECT C.NUNOTA, C.NUMNOTA, C.DTNEG, C.CODTIPOPER, I.CODPROD, I.CONTROLE, I.QTDNEG
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        WHERE C.NUMNOTA IN (5817, 5818)
          AND I.CODPROD = 581
        ORDER BY C.NUMNOTA, C.NUNOTA, I.SEQUENCIA
    `);

    const q2 = await executarSQL(`
        SELECT C.NUNOTA, C.NUMNOTA, C.DTNEG, C.CODTIPOPER, I.CODPROD, I.CONTROLE, I.QTDNEG
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        WHERE C.NUMNOTA IN (58715872, 58465849)
          AND I.CODPROD = 581
        ORDER BY C.NUMNOTA, C.NUNOTA, I.SEQUENCIA
    `);

    const q3 = await executarSQL(`
        SELECT C.NUNOTA, C.NUMNOTA, C.DTNEG, C.CODTIPOPER, I.CODPROD, I.CONTROLE, I.QTDNEG
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        WHERE C.NUMNOTA = 109779000000
          AND I.CODPROD = 365
        ORDER BY C.NUNOTA, I.SEQUENCIA
    `);

    const q4 = await executarSQL(`
        SELECT C.CODTIPOPER, SUM(CAST(I.QTDNEG AS FLOAT)) AS QTD
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        WHERE C.IDIPROC = 1169
          AND I.CODPROD = 622
        GROUP BY C.CODTIPOPER
        ORDER BY C.CODTIPOPER
    `);

      const q5 = await executarSQL(`
        SELECT C.IDIPROC, I.CODPROD, SUM(CAST(I.QTDNEG AS FLOAT)) AS QTD
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        WHERE C.IDIPROC IN (1152, 1154, 1169)
          AND C.CODTIPOPER IN (704, 705, 706, 800)
        GROUP BY C.IDIPROC, I.CODPROD
        ORDER BY C.IDIPROC, I.CODPROD
      `);

    console.log('--- NOTAS 5817/5818 COD581 ---');
    console.log(JSON.stringify(q1.registros || [], null, 2));

    console.log('--- NOTAS 58715872/58465849 COD581 ---');
    console.log(JSON.stringify(q2.registros || [], null, 2));

    console.log('--- NOTA 109779000000 COD365 ---');
    console.log(JSON.stringify(q3.registros || [], null, 2));

    console.log('--- CONSUMO OP 1169 COD622 POR TOP ---');
    console.log(JSON.stringify(q4.registros || [], null, 2));

    console.log('--- CONSUMO MP POR OP (1152, 1154, 1169) ---');
    console.log(JSON.stringify(q5.registros || [], null, 2));
}

main().catch((err) => {
    console.error('Erro:', err.message);
    process.exit(1);
});
