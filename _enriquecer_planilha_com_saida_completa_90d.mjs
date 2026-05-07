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

function csvEscape(v) {
    const s = v == null ? '' : String(v);
    if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

function fmtDate(raw) {
    if (!raw) return '';
    const s = String(raw).replace(/\D/g, '').slice(0, 8);
    if (s.length !== 8) return String(raw);
    return `${s.slice(0,2)}/${s.slice(2,4)}/${s.slice(4,8)}`;
}

function uniqJoin(values, sep = ' | ') {
    const arr = [...new Set(values.map(v => String(v || '').trim()).filter(Boolean))];
    return arr.join(sep);
}

function findLatestFillFile(dir) {
    const files = fs.readdirSync(dir)
        .filter(f => /_PREENCHIMENTO_FACIL\.csv$/i.test(f))
        .map(f => ({ full: path.join(dir, f), mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);

    if (!files.length) throw new Error('Nao encontrei arquivo *_PREENCHIMENTO_FACIL.csv.');
    return files[0].full;
}

async function queryInBatches(idList, makeSql, batchSize = 350) {
    const all = [];
    for (let i = 0; i < idList.length; i += batchSize) {
        const batch = idList.slice(i, i + batchSize);
        const sql = makeSql(batch);
        const r = await executarSQL(sql);
        all.push(...(r.registros || []));
    }
    return all;
}

function addVenda(vendasPorOp, row, metodo) {
    const op = Number(row.IDIPROC);
    const nunota = row.NUNOTA_SAIDA;
    if (!op || !nunota) return;

    if (!vendasPorOp.has(op)) vendasPorOp.set(op, new Map());
    const mapNota = vendasPorOp.get(op);

    if (!mapNota.has(nunota)) {
        mapNota.set(nunota, {
            NUNOTA_SAIDA: row.NUNOTA_SAIDA,
            NUMNOTA_SAIDA: row.NUMNOTA_SAIDA,
            DTNEG_SAIDA: row.DTNEG_SAIDA,
            CLIENTE: row.CLIENTE,
            CNPJ_CLIENTE: row.CNPJ_CLIENTE,
            QTD_SAIDA: Number(row.QTD_SAIDA || 0),
            metodos: new Set([metodo])
        });
    } else {
        const atual = mapNota.get(nunota);
        atual.QTD_SAIDA = Math.max(atual.QTD_SAIDA, Number(row.QTD_SAIDA || 0));
        atual.metodos.add(metodo);
    }
}

async function main() {
    const dir = process.cwd();
    const inFile = findLatestFillFile(dir);

    const raw = fs.readFileSync(inFile, 'utf8').replace(/^\uFEFF/, '');
    const rows = parseCsvSemicolon(raw);
    if (rows.length < 2) throw new Error('CSV sem dados');

    const headers = rows[0];
    const idxOp = headers.indexOf('OP_NUMERO_REFERENCIA');
    if (idxOp < 0) throw new Error('Coluna OP_NUMERO_REFERENCIA nao encontrada.');

    const idiprocs = [...new Set(rows.slice(1)
        .map(r => Number(r[idxOp]))
        .filter(n => Number.isInteger(n) && n > 0))];

    const vendasPorOp = new Map();

    // Metodo 1: venda direta por IDIPROC
    const diretas = await queryInBatches(idiprocs, batch => `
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
        WHERE C.IDIPROC IN (${batch.join(',')})
          AND C.TIPMOV = 'V'
        GROUP BY C.IDIPROC, C.NUNOTA, C.NUMNOTA, C.DTNEG, P.NOMEPARC, P.RAZAOSOCIAL, P.CGC_CPF
    `);
    diretas.forEach(r => addVenda(vendasPorOp, r, 'IDIPROC_DIRETO'));

    // Metodo 2: cadeia 707 -> TGFVAR -> venda
    const origem707 = await queryInBatches(idiprocs, batch => `
        SELECT IDIPROC, NUNOTA
        FROM TGFCAB
        WHERE IDIPROC IN (${batch.join(',')})
          AND CODTIPOPER = 707
    `);

    const mapOrigem707 = new Map();
    const nunotas707 = [];
    origem707.forEach(r => {
        const n = Number(r.NUNOTA);
        const op = Number(r.IDIPROC);
        if (!n || !op) return;
        mapOrigem707.set(n, op);
        nunotas707.push(n);
    });

    if (nunotas707.length) {
        const var1 = await queryInBatches(nunotas707, batch => `
            SELECT
                V.NUNOTAORIG,
                D.NUNOTA AS NUNOTA_SAIDA,
                D.NUMNOTA AS NUMNOTA_SAIDA,
                D.DTNEG AS DTNEG_SAIDA,
                ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS CLIENTE,
                P.CGC_CPF AS CNPJ_CLIENTE,
                SUM(I.QTDNEG) AS QTD_SAIDA
            FROM TGFVAR V
            JOIN TGFCAB D ON D.NUNOTA = V.NUNOTA
            JOIN TGFITE I ON I.NUNOTA = D.NUNOTA AND I.SEQUENCIA > 0
            LEFT JOIN TGFPAR P ON P.CODPARC = D.CODPARC
            WHERE V.NUNOTAORIG IN (${batch.join(',')})
              AND D.TIPMOV = 'V'
            GROUP BY V.NUNOTAORIG, D.NUNOTA, D.NUMNOTA, D.DTNEG, P.NOMEPARC, P.RAZAOSOCIAL, P.CGC_CPF
        `);

        var1.forEach(r => {
            const op = mapOrigem707.get(Number(r.NUNOTAORIG));
            if (!op) return;
            addVenda(vendasPorOp, { ...r, IDIPROC: op }, 'TGFVAR_707_1PASSO');
        });

        // 2 passos: 707 -> doc intermediario -> venda
        const interm = await queryInBatches(nunotas707, batch => `
            SELECT DISTINCT V.NUNOTA AS NUNOTA_INTERM, V.NUNOTAORIG
            FROM TGFVAR V
            WHERE V.NUNOTAORIG IN (${batch.join(',')})
        `);

        const mapIntermToOrig = new Map();
        const nInterm = [];
        interm.forEach(r => {
            const ni = Number(r.NUNOTA_INTERM);
            const no = Number(r.NUNOTAORIG);
            if (!ni || !no) return;
            mapIntermToOrig.set(ni, no);
            nInterm.push(ni);
        });

        if (nInterm.length) {
            const var2 = await queryInBatches(nInterm, batch => `
                SELECT
                    V.NUNOTAORIG AS NUNOTA_INTERM,
                    D.NUNOTA AS NUNOTA_SAIDA,
                    D.NUMNOTA AS NUMNOTA_SAIDA,
                    D.DTNEG AS DTNEG_SAIDA,
                    ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS CLIENTE,
                    P.CGC_CPF AS CNPJ_CLIENTE,
                    SUM(I.QTDNEG) AS QTD_SAIDA
                FROM TGFVAR V
                JOIN TGFCAB D ON D.NUNOTA = V.NUNOTA
                JOIN TGFITE I ON I.NUNOTA = D.NUNOTA AND I.SEQUENCIA > 0
                LEFT JOIN TGFPAR P ON P.CODPARC = D.CODPARC
                WHERE V.NUNOTAORIG IN (${batch.join(',')})
                  AND D.TIPMOV = 'V'
                GROUP BY V.NUNOTAORIG, D.NUNOTA, D.NUMNOTA, D.DTNEG, P.NOMEPARC, P.RAZAOSOCIAL, P.CGC_CPF
            `);

            var2.forEach(r => {
                const orig707 = mapIntermToOrig.get(Number(r.NUNOTA_INTERM));
                const op = mapOrigem707.get(Number(orig707));
                if (!op) return;
                addVenda(vendasPorOp, { ...r, IDIPROC: op }, 'TGFVAR_707_2PASSOS');
            });
        }
    }

    // Metodo 3: venda por lote PA (quando existir)
    const porLote = await queryInBatches(idiprocs, batch => `
        SELECT
            PA.IDIPROC,
            C.NUNOTA AS NUNOTA_SAIDA,
            C.NUMNOTA AS NUMNOTA_SAIDA,
            C.DTNEG AS DTNEG_SAIDA,
            ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS CLIENTE,
            P.CGC_CPF AS CNPJ_CLIENTE,
            SUM(I.QTDNEG) AS QTD_SAIDA
        FROM TPRIPA PA
        JOIN TGFITE I ON I.CODPROD = PA.CODPRODPA
                      AND I.CONTROLE = PA.NROLOTE
                      AND I.SEQUENCIA > 0
        JOIN TGFCAB C ON C.NUNOTA = I.NUNOTA
        LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
        WHERE PA.IDIPROC IN (${batch.join(',')})
          AND C.TIPMOV = 'V'
          AND PA.NROLOTE IS NOT NULL
          AND LTRIM(RTRIM(PA.NROLOTE)) <> ''
        GROUP BY PA.IDIPROC, C.NUNOTA, C.NUMNOTA, C.DTNEG, P.NOMEPARC, P.RAZAOSOCIAL, P.CGC_CPF
    `);
    porLote.forEach(r => addVenda(vendasPorOp, r, 'LOTE_PA'));

    const extraHeaders = [
        'NFS_SAIDA_NUMEROS_REFERENCIA',
        'NUNOTAS_SAIDA_REFERENCIA',
        'DATAS_SAIDA_REFERENCIA',
        'CLIENTES_SAIDA_REFERENCIA',
        'CNPJS_CLIENTES_SAIDA_REFERENCIA',
        'QTD_TOTAL_SAIDA_KG_REFERENCIA',
        'METODO_IDENTIFICACAO_VENDA',
        'STATUS_RASTREIO_ATE_VENDA'
    ];

    const out = [];
    out.push([...headers, ...extraHeaders].map(csvEscape).join(';'));

    let comVenda = 0;
    let semVenda = 0;

    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const op = Number(row[idxOp]);

        const mapNotas = vendasPorOp.get(op) || new Map();
        const lista = [...mapNotas.values()];

        let nums = '';
        let nuns = '';
        let datas = '';
        let clientes = '';
        let cnpjs = '';
        let qtdTot = '';
        let metodos = '';
        let status = '';

        if (lista.length) {
            comVenda++;
            nums = uniqJoin(lista.map(x => x.NUMNOTA_SAIDA));
            nuns = uniqJoin(lista.map(x => x.NUNOTA_SAIDA));
            datas = uniqJoin(lista.map(x => fmtDate(x.DTNEG_SAIDA)));
            clientes = uniqJoin(lista.map(x => x.CLIENTE));
            cnpjs = uniqJoin(lista.map(x => x.CNPJ_CLIENTE));
            metodos = uniqJoin(lista.flatMap(x => [...x.metodos]));
            const soma = lista.reduce((s, x) => s + Number(x.QTD_SAIDA || 0), 0);
            qtdTot = soma.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

            if (metodos.includes('IDIPROC_DIRETO') || metodos.includes('TGFVAR_707_1PASSO') || metodos.includes('TGFVAR_707_2PASSOS')) {
                status = 'COM_VENDA_EVIDENCIA_FORTE';
            } else {
                status = 'COM_VENDA_POR_LOTE_PA';
            }
        } else {
            semVenda++;
            status = 'SEM_VENDA_IDENTIFICADA';
        }

        out.push([...row, nums, nuns, datas, clientes, cnpjs, qtdTot, metodos, status].map(csvEscape).join(';'));
    }

    const outFile = inFile.replace(/\.csv$/i, '_COM_VENDA_FINAL_COMPLETA.csv');
    fs.writeFileSync(outFile, '\uFEFF' + out.join('\r\n'), 'utf8');

    console.log(`Base: ${inFile}`);
    console.log(`Saida: ${outFile}`);
    console.log(`Linhas: ${rows.length - 1}`);
    console.log(`Com venda: ${comVenda}`);
    console.log(`Sem venda: ${semVenda}`);
    console.log(`Metodos usados: IDIPROC_DIRETO, TGFVAR_707_1PASSO, TGFVAR_707_2PASSOS, LOTE_PA`);
}

main().catch(err => {
    console.error('Erro:', err.message);
    process.exit(1);
});
