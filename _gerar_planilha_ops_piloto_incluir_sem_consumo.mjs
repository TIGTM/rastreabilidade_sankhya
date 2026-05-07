import fs from 'node:fs';
import path from 'node:path';
import { executarSQL } from './sankhya-api.js';

const OPS_ALVO = [1164, 1175];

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

async function queryOpBase() {
    const sql = `
        SELECT IDIPROC, NROLOTE, STATUSPROC, DHINST, DHTERMINO
        FROM TPRIPROC
        WHERE IDIPROC IN (${OPS_ALVO.join(',')})
        ORDER BY IDIPROC
    `;
    const r = await executarSQL(sql);
    return r.registros || [];
}

async function queryConsumoOps() {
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
          AND C.IDIPROC IN (${OPS_ALVO.join(',')})
        GROUP BY C.IDIPROC, PR2.NROLOTE, I.CODPROD, PRmp.DESCRPROD
        ORDER BY C.IDIPROC, I.CODPROD
    `;
    const r = await executarSQL(sql);
    return r.registros || [];
}

async function queryVinculosTprinota() {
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
        WHERE T.IDIPROC IN (${OPS_ALVO.join(',')})
        ORDER BY T.IDIPROC, T.NUNOTA
    `;
    const r = await executarSQL(sql);
    return r.registros || [];
}

async function queryVendasOpDireto() {
    const sql = `
        SELECT
            C.IDIPROC,
            C.NUNOTA AS NUNOTA_SAIDA,
            C.NUMNOTA AS NUMNOTA_SAIDA,
            C.DTNEG AS DTNEG_SAIDA,
            ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS CLIENTE,
            P.CGC_CPF AS CNPJ_CLIENTE,
            SUM(I.QTDNEG) AS QTD_SAIDA
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA AND I.SEQUENCIA > 0
        LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
        WHERE C.IDIPROC IN (${OPS_ALVO.join(',')})
          AND C.TIPMOV = 'V'
        GROUP BY C.IDIPROC, C.NUNOTA, C.NUMNOTA, C.DTNEG, P.NOMEPARC, P.RAZAOSOCIAL, P.CGC_CPF
        ORDER BY C.IDIPROC, C.DTNEG DESC
    `;
    const r = await executarSQL(sql);
    return r.registros || [];
}

async function main() {
    const [opBase, consumoRows, vincRows, vendasRows] = await Promise.all([
        queryOpBase(),
        queryConsumoOps(),
        queryVinculosTprinota(),
        queryVendasOpDireto()
    ]);

    if (!opBase.length) {
        console.log('Nao encontrei as OPs alvo em TPRIPROC.');
        return;
    }

    const consumoMap = new Map();
    for (const c of consumoRows) {
        const op = Number(c.IDIPROC);
        if (!consumoMap.has(op)) consumoMap.set(op, []);
        consumoMap.get(op).push(c);
    }

    const vincMap = new Map();
    for (const v of vincRows) {
        const op = Number(v.IDIPROC);
        if (!vincMap.has(op)) vincMap.set(op, []);
        vincMap.get(op).push(v);
    }

    const vendaMap = new Map();
    for (const v of vendasRows) {
        const op = Number(v.IDIPROC);
        if (!vendaMap.has(op)) vendaMap.set(op, []);
        vendaMap.get(op).push(v);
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
        'OP_LOTE_REFERENCIA',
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
        'NFS_SAIDA_NUMEROS_REFERENCIA',
        'NUNOTAS_SAIDA_REFERENCIA',
        'DATAS_SAIDA_REFERENCIA',
        'CLIENTES_SAIDA_REFERENCIA',
        'CNPJS_CLIENTES_SAIDA_REFERENCIA',
        'QTD_TOTAL_SAIDA_KG_REFERENCIA',
        'STATUS_RASTREIO_ATE_VENDA',
        'REGRA_QTD_NAO_EDITAR'
    ];

    const lines = [headers.map(csvEscape).join(';')];

    let totalRows = 0;
    let semConsumoRows = 0;

    for (const opInfo of opBase) {
        const op = Number(opInfo.IDIPROC);
        const consumoLista = consumoMap.get(op) || [];
        const vincs = vincMap.get(op) || [];
        const vends = vendaMap.get(op) || [];

        const nunotas = uniqJoin(vincs.map(v => v.NUNOTA));
        const numnotas = uniqJoin(vincs.map(v => v.NUMNOTA));
        const fornecedores = uniqJoin(vincs.map(v => v.FORNECEDOR));
        const cnpjs = uniqJoin(vincs.map(v => v.CNPJ));

        const nfSaida = uniqJoin(vends.map(v => v.NUMNOTA_SAIDA));
        const nunotaSaida = uniqJoin(vends.map(v => v.NUNOTA_SAIDA));
        const dtSaida = uniqJoin(vends.map(v => asPtDate(v.DTNEG_SAIDA)));
        const cliSaida = uniqJoin(vends.map(v => v.CLIENTE));
        const cnpjSaida = uniqJoin(vends.map(v => v.CNPJ_CLIENTE));
        const qtdSaida = asPtNumber(vends.reduce((s, v) => s + Number(v.QTD_SAIDA || 0), 0), 3);
        const statusVenda = vends.length ? 'COM_VENDA_IDENTIFICADA_POR_OP' : 'SEM_VENDA_IDENTIFICADA_PELA_OP';

        if (consumoLista.length === 0) {
            semConsumoRows++;
            totalRows++;
            const out = [
                'PENDENTE: OP SEM CONSUMO 704/705/706 NO PERIODO',
                'ALTA',
                '', '', '', '', '', '', '', '', '',
                'RETROATIVO',
                op,
                opInfo.NROLOTE || '',
                '',
                '',
                '',
                0,
                '',
                '',
                nunotas,
                numnotas,
                fornecedores,
                cnpjs,
                nfSaida,
                nunotaSaida,
                dtSaida,
                cliSaida,
                cnpjSaida,
                vends.length ? qtdSaida : '',
                statusVenda,
                'Sem consumo registrado, preencher vinculo manualmente se aplicavel'
            ];
            lines.push(out.map(csvEscape).join(';'));
            continue;
        }

        for (const row of consumoLista) {
            totalRows++;
            const status = vincs.length ? 'PENDENTE: DETALHAR MP/LOTE/QTD (RETROATIVO)' : 'PENDENTE: SEM VINCULO NF->OP';
            const prioridade = vincs.length ? 'MEDIA' : 'ALTA';

            const out = [
                status,
                prioridade,
                '', '', '', '', '', '',
                asPtNumber(row.QTD_CONSUMIDA_KG, 3),
                '',
                '',
                'RETROATIVO',
                op,
                row.LOTE_OP || opInfo.NROLOTE || '',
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
                nfSaida,
                nunotaSaida,
                dtSaida,
                cliSaida,
                cnpjSaida,
                vends.length ? qtdSaida : '',
                statusVenda,
                'QTD_VINCULAR deve ser <= QTD_CONSUMIDA_KG_REFERENCIA'
            ];

            lines.push(out.map(csvEscape).join(';'));
        }
    }

    const outFile = path.join(process.cwd(), `pendencias_ops_piloto_${OPS_ALVO.join('_')}_INCLUINDO_SEM_CONSUMO_PREENCHIMENTO_FACIL.csv`);
    fs.writeFileSync(outFile, '\uFEFF' + lines.join('\r\n'), 'utf8');

    console.log('Arquivo gerado:', outFile);
    console.log('Total de linhas de trabalho:', totalRows);
    console.log('Linhas de OP sem consumo:', semConsumoRows);
}

main().catch(err => {
    console.error('Erro:', err.message);
    process.exit(1);
});
