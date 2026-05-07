import fs from 'node:fs';
import path from 'node:path';
import { executarSQL } from './sankhya-api.js';

function yyyymmdd(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}${m}${d}`;
}

function asPtDate(raw) {
    if (!raw) return '';
    const s = String(raw).replace(/\D/g, '').slice(0, 8);
    if (s.length !== 8) return String(raw);
    return `${s.slice(0, 2)}/${s.slice(2, 4)}/${s.slice(4, 8)}`;
}

function asPtNumber(v, dec = 3) {
    const n = Number(v || 0);
    return n.toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function csvEscape(value) {
    const str = value == null ? '' : String(value);
    if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

async function main() {
    const fimDate = new Date();
    const iniDate = new Date();
    iniDate.setDate(iniDate.getDate() - 90);

    const dtIni = yyyymmdd(iniDate);
    const dtFim = yyyymmdd(fimDate);

    const consumoSql = `
        SELECT
            C.IDIPROC                AS IDIPROC,
            PR2.NROLOTE              AS LOTE_OP,
            I.CODPROD                AS COD_MP,
            PRmp.DESCRPROD           AS MATERIA_PRIMA,
            MIN(C.DTNEG)             AS PRIMEIRA_BAIXA,
            MAX(C.DTNEG)             AS ULTIMA_BAIXA,
            COUNT(DISTINCT C.NUNOTA) AS APONTAMENTOS,
            SUM(I.QTDNEG)            AS QTD_CONSUMIDA_KG
        FROM TGFCAB C
        INNER JOIN TGFITE I     ON I.NUNOTA = C.NUNOTA
        INNER JOIN TGFPRO PRmp  ON PRmp.CODPROD = I.CODPROD
        LEFT  JOIN TPRIPROC PR2 ON PR2.IDIPROC = C.IDIPROC
        WHERE C.DTNEG BETWEEN '${dtIni}' AND '${dtFim}'
          AND C.CODTIPOPER IN (704, 705, 706)
          AND C.IDIPROC IS NOT NULL
        GROUP BY C.IDIPROC, PR2.NROLOTE, I.CODPROD, PRmp.DESCRPROD
        ORDER BY C.IDIPROC, I.CODPROD
    `;

    const consumoR = await executarSQL(consumoSql);
    const consumoRows = consumoR.registros || [];

    if (!consumoRows.length) {
        console.log('Nenhum consumo encontrado para os ultimos 90 dias.');
        return;
    }

    const idiprocs = [...new Set(consumoRows.map(r => Number(r.IDIPROC)).filter(Boolean))];

    // Busca vinculos existentes em batches para evitar SQL muito grande
    const vinculos = [];
    const batchSize = 500;
    for (let i = 0; i < idiprocs.length; i += batchSize) {
        const batch = idiprocs.slice(i, i + batchSize);
        const sql = `
            SELECT
                T.IDIPROC,
                T.NUNOTA,
                C.NUMNOTA,
                C.DTNEG,
                ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS FORNECEDOR,
                P.CGC_CPF AS CNPJ
            FROM TPRINOTA T
            LEFT JOIN TGFCAB C ON C.NUNOTA = T.NUNOTA
            LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
            WHERE T.IDIPROC IN (${batch.join(',')})
            ORDER BY T.IDIPROC, T.NUNOTA
        `;
        const r = await executarSQL(sql);
        vinculos.push(...(r.registros || []));
    }

    const vincMap = new Map();
    for (const v of vinculos) {
        const key = Number(v.IDIPROC);
        if (!vincMap.has(key)) vincMap.set(key, []);
        vincMap.get(key).push(v);
    }

    const headers = [
        'Status da Pendencia',
        'Numero da OP',
        'Lote da OP',
        'Codigo da MP',
        'Nome da Materia-Prima',
        'Quantidade Consumida (KG) - 90 dias',
        'Qtd de Apontamentos',
        'Primeira Baixa',
        'Ultima Baixa',
        'NUNOTA ja vinculada na OP (se houver)',
        'Numero da NF ja vinculada (se houver)',
        'Fornecedor da NF ja vinculada (se houver)',
        'CNPJ Fornecedor ja vinculado (se houver)',
        'NUNOTA para vincular (PREENCHER)',
        'Numero da NF fornecedor (PREENCHER)',
        'Data da NF fornecedor (PREENCHER)',
        'Fornecedor (PREENCHER)',
        'CNPJ Fornecedor (PREENCHER)',
        'Lote do Fornecedor (PREENCHER)',
        'Quantidade Vinculada (KG) (PREENCHER)',
        'Origem do Vinculo (PREENCHER: RETROATIVO)',
        'Responsavel pelo Preenchimento',
        'Observacoes'
    ];

    const csvLines = [headers.map(csvEscape).join(';')];

    let semVinculo = 0;
    let comVinculoSemDetalhe = 0;

    for (const row of consumoRows) {
        const idiproc = Number(row.IDIPROC);
        const vincs = vincMap.get(idiproc) || [];

        const nunotas = [...new Set(vincs.map(v => v.NUNOTA).filter(Boolean))].join(' | ');
        const numnotas = [...new Set(vincs.map(v => v.NUMNOTA).filter(Boolean))].join(' | ');
        const fornecedores = [...new Set(vincs.map(v => v.FORNECEDOR).filter(Boolean))].join(' | ');
        const cnpjs = [...new Set(vincs.map(v => v.CNPJ).filter(Boolean))].join(' | ');

        let status;
        if (!vincs.length) {
            status = 'PENDENTE: SEM VINCULO NF->OP';
            semVinculo++;
        } else {
            status = 'PENDENTE: DETALHAR MP/LOTE/QTD (RETROATIVO)';
            comVinculoSemDetalhe++;
        }

        const line = [
            status,
            idiproc,
            row.LOTE_OP || '',
            row.COD_MP || '',
            row.MATERIA_PRIMA || '',
            asPtNumber(row.QTD_CONSUMIDA_KG, 3),
            row.APONTAMENTOS || 0,
            asPtDate(row.PRIMEIRA_BAIXA),
            asPtDate(row.ULTIMA_BAIXA),
            nunotas,
            numnotas,
            fornecedores,
            cnpjs,
            '', // NUNOTA preencher
            '', // NUMNOTA preencher
            '', // Data NF preencher
            '', // Fornecedor preencher
            '', // CNPJ preencher
            '', // Lote fornecedor preencher
            asPtNumber(row.QTD_CONSUMIDA_KG, 3), // sugestao inicial
            'RETROATIVO',
            '',
            ''
        ];

        csvLines.push(line.map(csvEscape).join(';'));
    }

    const outFile = path.join(process.cwd(), `pendencias_retroativo_90d_${dtIni}_${dtFim}.csv`);
    fs.writeFileSync(outFile, '\uFEFF' + csvLines.join('\r\n'), 'utf8');

    console.log('\n=== RESUMO ===');
    console.log(`Periodo: ${dtIni} a ${dtFim}`);
    console.log(`Linhas geradas: ${consumoRows.length}`);
    console.log(`Pendentes sem vinculo NF->OP: ${semVinculo}`);
    console.log(`Pendentes para detalhar MP/lote: ${comVinculoSemDetalhe}`);
    console.log(`Arquivo: ${outFile}`);
}

main().catch(err => {
    console.error('Erro ao gerar planilha:', err.message);
    process.exit(1);
});
