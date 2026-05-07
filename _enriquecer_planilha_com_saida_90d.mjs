import fs from 'node:fs';
import path from 'node:path';
import { executarSQL } from './sankhya-api.js';

function parseCsvSemicolon(content) {
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < content.length; i++) {
        const ch = content[i];
        const next = content[i + 1];

        if (inQuotes) {
            if (ch === '"' && next === '"') {
                cell += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                cell += ch;
            }
            continue;
        }

        if (ch === '"') {
            inQuotes = true;
            continue;
        }

        if (ch === ';') {
            row.push(cell);
            cell = '';
            continue;
        }

        if (ch === '\n') {
            row.push(cell.replace(/\r$/, ''));
            rows.push(row);
            row = [];
            cell = '';
            continue;
        }

        cell += ch;
    }

    if (cell.length > 0 || row.length > 0) {
        row.push(cell.replace(/\r$/, ''));
        rows.push(row);
    }

    return rows;
}

function csvEscape(value) {
    const str = value == null ? '' : String(value);
    if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function fmtDate(raw) {
    if (!raw) return '';
    const s = String(raw).replace(/\D/g, '').slice(0, 8);
    if (s.length !== 8) return String(raw);
    return `${s.slice(0, 2)}/${s.slice(2, 4)}/${s.slice(4, 8)}`;
}

function findLatestFillFile(dir) {
    const files = fs.readdirSync(dir)
        .filter(f => /_PREENCHIMENTO_FACIL\.csv$/i.test(f))
        .map(f => ({
            full: path.join(dir, f),
            mtime: fs.statSync(path.join(dir, f)).mtimeMs
        }))
        .sort((a, b) => b.mtime - a.mtime);

    if (!files.length) {
        throw new Error('Nao encontrei arquivo *_PREENCHIMENTO_FACIL.csv para enriquecer.');
    }

    return files[0].full;
}

function uniqJoin(values, sep = ' | ') {
    const arr = [...new Set(values.filter(Boolean).map(v => String(v).trim()).filter(v => v !== ''))];
    return arr.join(sep);
}

async function querySaidasPorOp(idiprocs) {
    const all = [];
    const batchSize = 400;

    for (let i = 0; i < idiprocs.length; i += batchSize) {
        const batch = idiprocs.slice(i, i + batchSize);
        const sql = `
            SELECT
                C.IDIPROC,
                C.NUNOTA AS NUNOTA_SAIDA,
                C.NUMNOTA AS NUMNOTA_SAIDA,
                C.DTNEG AS DTNEG_SAIDA,
                ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS CLIENTE,
                P.CGC_CPF AS CNPJ_CLIENTE,
                I.CODPROD AS CODPROD_SAIDA,
                PR.DESCRPROD AS PRODUTO_SAIDA,
                SUM(I.QTDNEG) AS QTD_SAIDA
            FROM TGFCAB C
            JOIN TGFITE I ON I.NUNOTA = C.NUNOTA AND I.SEQUENCIA > 0
            JOIN TGFPRO PR ON PR.CODPROD = I.CODPROD
            LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
            WHERE C.IDIPROC IN (${batch.join(',')})
              AND C.TIPMOV = 'V'
            GROUP BY
                C.IDIPROC,
                C.NUNOTA,
                C.NUMNOTA,
                C.DTNEG,
                P.NOMEPARC,
                P.RAZAOSOCIAL,
                P.CGC_CPF,
                I.CODPROD,
                PR.DESCRPROD
            ORDER BY C.IDIPROC, C.DTNEG DESC, C.NUNOTA
        `;

        const r = await executarSQL(sql);
        all.push(...(r.registros || []));
    }

    return all;
}

async function main() {
    const dir = process.cwd();
    const inFile = findLatestFillFile(dir);

    const raw = fs.readFileSync(inFile, 'utf8').replace(/^\uFEFF/, '');
    const rows = parseCsvSemicolon(raw);
    if (rows.length < 2) throw new Error('Arquivo de preenchimento sem dados.');

    const headers = rows[0];
    const idxOp = headers.indexOf('OP_NUMERO_REFERENCIA');
    if (idxOp < 0) throw new Error('Coluna OP_NUMERO_REFERENCIA nao encontrada.');

    const idiprocs = [...new Set(rows.slice(1)
        .map(r => Number(r[idxOp]))
        .filter(n => Number.isInteger(n) && n > 0))];

    const saidas = await querySaidasPorOp(idiprocs);

    const map = new Map();
    for (const s of saidas) {
        const op = Number(s.IDIPROC);
        if (!map.has(op)) map.set(op, []);
        map.get(op).push(s);
    }

    const extraHeaders = [
        'NFS_SAIDA_NUMEROS_REFERENCIA',
        'NUNOTAS_SAIDA_REFERENCIA',
        'DATAS_SAIDA_REFERENCIA',
        'CLIENTES_SAIDA_REFERENCIA',
        'CNPJS_CLIENTES_SAIDA_REFERENCIA',
        'QTD_TOTAL_SAIDA_KG_REFERENCIA',
        'STATUS_RASTREIO_ATE_VENDA'
    ];

    const outLines = [];
    outLines.push([...headers, ...extraHeaders].map(csvEscape).join(';'));

    let comSaida = 0;
    let semSaida = 0;

    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const op = Number(row[idxOp]);
        const lista = map.get(op) || [];

        let nfs = '';
        let nunotas = '';
        let datas = '';
        let clientes = '';
        let cnpjs = '';
        let qtdTot = '';
        let statusVenda = '';

        if (lista.length > 0) {
            comSaida++;
            nfs = uniqJoin(lista.map(x => x.NUMNOTA_SAIDA));
            nunotas = uniqJoin(lista.map(x => x.NUNOTA_SAIDA));
            datas = uniqJoin(lista.map(x => fmtDate(x.DTNEG_SAIDA)));
            clientes = uniqJoin(lista.map(x => x.CLIENTE));
            cnpjs = uniqJoin(lista.map(x => x.CNPJ_CLIENTE));
            const soma = lista.reduce((s, x) => s + Number(x.QTD_SAIDA || 0), 0);
            qtdTot = soma.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
            statusVenda = 'COM_VENDA_IDENTIFICADA';
        } else {
            semSaida++;
            statusVenda = 'SEM_VENDA_IDENTIFICADA_PELA_OP';
        }

        outLines.push([...row, nfs, nunotas, datas, clientes, cnpjs, qtdTot, statusVenda].map(csvEscape).join(';'));
    }

    const outFile = inFile.replace(/\.csv$/i, '_COM_VENDA_FINAL.csv');
    fs.writeFileSync(outFile, '\uFEFF' + outLines.join('\r\n'), 'utf8');

    console.log(`Base: ${inFile}`);
    console.log(`Saida: ${outFile}`);
    console.log(`Linhas: ${rows.length - 1}`);
    console.log(`Com venda: ${comSaida}`);
    console.log(`Sem venda: ${semSaida}`);
}

main().catch(err => {
    console.error('Erro ao enriquecer planilha:', err.message);
    process.exit(1);
});
