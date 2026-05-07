import fs from 'node:fs';
import path from 'node:path';
import { executarSQL } from './sankhya-api.js';

const CODEMP_PADRAO = 2;
const CODLOCAL_PA = 103;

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

function uniqJoin(values, sep = ' | ') {
    return [...new Set(values.filter(Boolean).map(v => String(v).trim()).filter(v => v !== ''))].join(sep);
}

async function querySaldoPA() {
    const sql = `
        SELECT
            E.CODPROD,
            P.DESCRPROD AS NOME_PA,
            SUM(ISNULL(E.ESTOQUE, 0)) AS ESTOQUE_TOTAL_KG,
            SUM(ISNULL(E.ESTOQUE, 0) - ISNULL(E.RESERVADO, 0)) AS ESTOQUE_DISPONIVEL_KG
        FROM TGFEST E
        JOIN TGFPRO P ON P.CODPROD = E.CODPROD
        WHERE E.CODEMP = ${CODEMP_PADRAO}
          AND E.CODLOCAL = ${CODLOCAL_PA}
          AND E.ESTOQUE > 0
        GROUP BY E.CODPROD, P.DESCRPROD
        ORDER BY E.CODPROD
    `;

    const r = await executarSQL(sql);
    return r.registros || [];
}

async function queryOpsPorPa(codPAs) {
    if (!codPAs.length) return [];

    const sql = `
        SELECT
            P.IDIPROC,
            P.NROLOTE AS LOTE_OP,
            P.STATUSPROC,
            PA.CODPRODPA,
            PR.DESCRPROD AS NOME_PA,
            PA.NROLOTE AS LOTE_PA,
            PA.QTDPRODUZIR,
            PA.CONCLUIDO,
            PA.DTFAB,
            PA.DTVAL
        FROM TPRIPROC P
        JOIN TPRIPA PA ON PA.IDIPROC = P.IDIPROC
        JOIN TGFPRO PR ON PR.CODPROD = PA.CODPRODPA
        WHERE PA.CODPRODPA IN (${codPAs.join(',')})
          AND ISNULL(PA.CONCLUIDO, 'N') = 'N'
        ORDER BY P.IDIPROC DESC
    `;

    const r = await executarSQL(sql);
    return r.registros || [];
}

async function queryConsumoPorOps(idiprocs) {
    if (!idiprocs.length) return [];

    const rows = [];
    const batchSize = 500;

    for (let i = 0; i < idiprocs.length; i += batchSize) {
        const batch = idiprocs.slice(i, i + batchSize);
        const sql = `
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
            WHERE C.CODTIPOPER IN (704, 705, 706)
              AND C.IDIPROC IN (${batch.join(',')})
            GROUP BY C.IDIPROC, PR2.NROLOTE, I.CODPROD, PRmp.DESCRPROD
            ORDER BY C.IDIPROC, I.CODPROD
        `;

        const r = await executarSQL(sql);
        rows.push(...(r.registros || []));
    }

    return rows;
}

async function queryVinculos(idiprocs) {
    if (!idiprocs.length) return [];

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

    return vinculos;
}

async function main() {
    const saldoPA = await querySaldoPA();

    if (!saldoPA.length) {
        console.log('Nao encontrei saldo atual de PA no local 103.');
        return;
    }

    const codPAs = [...new Set(saldoPA.map(r => Number(r.CODPROD)).filter(Boolean))];
    const saldoMap = new Map();
    const nomePaMap = new Map();
    for (const s of saldoPA) {
        const cod = Number(s.CODPROD);
        saldoMap.set(cod, {
            total: Number(s.ESTOQUE_TOTAL_KG || 0),
            disponivel: Number(s.ESTOQUE_DISPONIVEL_KG || 0)
        });
        nomePaMap.set(cod, s.NOME_PA || '');
    }

    const opsPA = await queryOpsPorPa(codPAs);

    if (!opsPA.length) {
        console.log('Ha saldo de PA, mas nenhuma OP aberta foi encontrada para esses PAs.');
        return;
    }

    const idiprocs = [...new Set(opsPA.map(r => Number(r.IDIPROC)).filter(Boolean))];
    const [consumoRows, vinculos] = await Promise.all([
        queryConsumoPorOps(idiprocs),
        queryVinculos(idiprocs)
    ]);

    const consumoMap = new Map();
    for (const c of consumoRows) {
        const op = Number(c.IDIPROC);
        if (!consumoMap.has(op)) consumoMap.set(op, []);
        consumoMap.get(op).push(c);
    }

    const vincMap = new Map();
    for (const v of vinculos) {
        const op = Number(v.IDIPROC);
        if (!vincMap.has(op)) vincMap.set(op, []);
        vincMap.get(op).push(v);
    }

    const headers = [
        'STATUS_PENDENCIA_NAO_EDITAR',
        'PRIORIDADE',
        'PREENCHA_NUNOTA_CORRETA',
        'PREENCHA_NUMERO_NF',
        'PREENCHA_DATA_NF_DDMMYYYY',
        'PREENCHA_FORNECEDOR',
        'PREENCHA_CNPJ',
        'PREENCHA_LOTE_FORNECEDOR',
        'PREENCHA_QTD_VINCULAR_KG',
        'PREENCHA_RESPONSAVEL',
        'PREENCHA_OBSERVACOES',
        'ORIGEM_VINCULO_PADRAO_NAO_EDITAR',
        'OP_NUMERO_REFERENCIA',
        'OP_STATUS_REFERENCIA',
        'OP_LOTE_REFERENCIA',
        'PA_CODIGO_REFERENCIA',
        'PA_NOME_REFERENCIA',
        'PA_LOTE_REFERENCIA',
        'PA_QTD_PLANEJADA_REFERENCIA',
        'PA_CONCLUIDO_REFERENCIA',
        'ESTOQUE_ATUAL_PA_TOTAL_KG_REFERENCIA',
        'ESTOQUE_ATUAL_PA_DISPONIVEL_KG_REFERENCIA',
        'MP_CODIGO_REFERENCIA',
        'MP_NOME_REFERENCIA',
        'QTD_CONSUMIDA_KG_REFERENCIA',
        'QTD_APONTAMENTOS_REFERENCIA',
        'PRIMEIRA_BAIXA_REFERENCIA',
        'ULTIMA_BAIXA_REFERENCIA',
        'NUNOTA_JA_VINCULADA_REFERENCIA',
        'NUMERO_NF_JA_VINCULADA_REFERENCIA',
        'FORNECEDOR_JA_VINCULADO_REFERENCIA',
        'CNPJ_JA_VINCULADO_REFERENCIA',
        'REGRA_QTD_NAO_EDITAR'
    ];

    const lines = [headers.map(csvEscape).join(';')];

    let linhasSemVinculo = 0;
    let linhasDetalhar = 0;
    let linhasOpSemConsumo = 0;

    for (const opInfo of opsPA) {
        const op = Number(opInfo.IDIPROC);
        const codPA = Number(opInfo.CODPRODPA);
        const saldo = saldoMap.get(codPA) || { total: 0, disponivel: 0 };
        const consumoLista = consumoMap.get(op) || [];
        const vincs = vincMap.get(op) || [];

        const nunotas = uniqJoin(vincs.map(v => v.NUNOTA));
        const numnotas = uniqJoin(vincs.map(v => v.NUMNOTA));
        const fornecedores = uniqJoin(vincs.map(v => v.FORNECEDOR));
        const cnpjs = uniqJoin(vincs.map(v => v.CNPJ));

        if (!consumoLista.length) {
            linhasOpSemConsumo++;
            const out = [
                'PENDENTE: OP COM PA EM ESTOQUE E SEM CONSUMO 704/705/706',
                'ALTA',
                '', '', '', '', '', '', '', '',
                'Baixa por apontamento/fluxo alternativo. Validar heranca de vinculo se aplicavel.',
                'RETROATIVO',
                op,
                opInfo.STATUSPROC || '',
                opInfo.LOTE_OP || '',
                codPA || '',
                opInfo.NOME_PA || nomePaMap.get(codPA) || '',
                opInfo.LOTE_PA || '',
                asPtNumber(opInfo.QTDPRODUZIR, 3),
                opInfo.CONCLUIDO || '',
                asPtNumber(saldo.total, 3),
                asPtNumber(saldo.disponivel, 3),
                '', '', 0, '', '', '',
                nunotas,
                numnotas,
                fornecedores,
                cnpjs,
                'Sem consumo 704/705/706. Preencher vinculo manual ou heranca OP origem.'
            ];
            lines.push(out.map(csvEscape).join(';'));
            continue;
        }

        for (const c of consumoLista) {
            const status = vincs.length
                ? 'PENDENTE: DETALHAR MP/LOTE/QTD (RETROATIVO)'
                : 'PENDENTE: SEM VINCULO NF->OP';
            const prioridade = vincs.length ? 'MEDIA' : 'ALTA';

            if (vincs.length) linhasDetalhar++; else linhasSemVinculo++;

            const out = [
                status,
                prioridade,
                '', '', '', '', '', '',
                asPtNumber(c.QTD_CONSUMIDA_KG, 3),
                '',
                '',
                'RETROATIVO',
                op,
                opInfo.STATUSPROC || '',
                c.LOTE_OP || opInfo.LOTE_OP || '',
                codPA || '',
                opInfo.NOME_PA || nomePaMap.get(codPA) || '',
                opInfo.LOTE_PA || '',
                asPtNumber(opInfo.QTDPRODUZIR, 3),
                opInfo.CONCLUIDO || '',
                asPtNumber(saldo.total, 3),
                asPtNumber(saldo.disponivel, 3),
                c.COD_MP || '',
                c.MATERIA_PRIMA || '',
                asPtNumber(c.QTD_CONSUMIDA_KG, 3),
                c.APONTAMENTOS || 0,
                asPtDate(c.PRIMEIRA_BAIXA),
                asPtDate(c.ULTIMA_BAIXA),
                nunotas,
                numnotas,
                fornecedores,
                cnpjs,
                'QTD_VINCULAR deve ser <= QTD_CONSUMIDA_KG_REFERENCIA'
            ];

            lines.push(out.map(csvEscape).join(';'));
        }
    }

    const outFile = path.join(
        process.cwd(),
        `pendencias_base_saldo_pa_em_estoque_${yyyymmdd(new Date())}_PREENCHIMENTO_FACIL.csv`
    );
    fs.writeFileSync(outFile, '\uFEFF' + lines.join('\r\n'), 'utf8');

    console.log('\n=== RESUMO PLANILHA BASE POR SALDO DE PA ===');
    console.log(`Produtos PA com saldo atual (local ${CODLOCAL_PA}): ${saldoPA.length}`);
    console.log(`OPs abertas encontradas para esses PAs: ${opsPA.length}`);
    console.log(`Linhas sem vinculo NF->OP: ${linhasSemVinculo}`);
    console.log(`Linhas para detalhar MP/lote/qtd: ${linhasDetalhar}`);
    console.log(`Linhas de OP sem consumo 704/705/706: ${linhasOpSemConsumo}`);
    console.log(`Arquivo: ${outFile}`);
}

main().catch(err => {
    console.error('Erro ao gerar planilha base por saldo de PA:', err.message);
    process.exit(1);
});
