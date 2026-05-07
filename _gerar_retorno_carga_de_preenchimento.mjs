import fs from 'node:fs';
import path from 'node:path';

function parseHerancaMap(argv) {
    const arg = argv.find(a => String(a).startsWith('--heranca='));
    const map = new Map();
    if (!arg) return map;

    const raw = String(arg).slice('--heranca='.length).trim();
    if (!raw) return map;

    const pares = raw.split(',').map(x => x.trim()).filter(Boolean);
    for (const par of pares) {
        const [dest, orig] = par.split(':').map(x => Number(String(x || '').trim()));
        if (Number.isInteger(dest) && dest > 0 && Number.isInteger(orig) && orig > 0) {
            map.set(dest, orig);
        }
    }
    return map;
}

function csvEscape(value) {
    const str = value == null ? '' : String(value);
    if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function parseCsvLine(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];

        if (ch === '"') {
            const next = line[i + 1];
            if (inQuotes && next === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
            continue;
        }

        if (ch === ';' && !inQuotes) {
            out.push(cur);
            cur = '';
            continue;
        }

        cur += ch;
    }

    out.push(cur);
    return out;
}

function parsePtNumber(raw) {
    if (raw == null) return NaN;
    let s = String(raw).trim();
    if (!s) return NaN;

    s = s.replace(/\s+/g, '');

    if (s.includes(',')) {
        s = s.replace(/\./g, '').replace(',', '.');
    }

    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
}

function asPtNumber(n, dec = 3) {
    return Number(n).toLocaleString('pt-BR', {
        minimumFractionDigits: dec,
        maximumFractionDigits: dec
    });
}

function normalizeText(v) {
    return v == null ? '' : String(v).trim();
}

function main() {
    const inArg = process.argv[2] || 'pendencias_ops_piloto_1164_1175_INCLUINDO_SEM_CONSUMO_PREENCHIMENTO_FACIL.csv';
    const inputPath = path.isAbsolute(inArg) ? inArg : path.join(process.cwd(), inArg);
    const herancaMap = parseHerancaMap(process.argv.slice(3));

    if (!fs.existsSync(inputPath)) {
        console.error('Arquivo de entrada nao encontrado:', inputPath);
        process.exit(1);
    }

    const raw = fs.readFileSync(inputPath, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter(line => line.trim() !== '');

    if (lines.length < 2) {
        console.error('CSV de entrada sem linhas de dados:', inputPath);
        process.exit(1);
    }

    const header = parseCsvLine(lines[0]);
    const idx = {
        status: header.indexOf('STATUS_PENDENCIA_NAO_EDITAR'),
        nunota: header.indexOf('PREENCHA_NUNOTA_CORRETA'),
        numeroNf: header.indexOf('PREENCHA_NUMERO_NF'),
        loteFor: header.indexOf('PREENCHA_LOTE_FORNECEDOR'),
        qtdVinc: header.indexOf('PREENCHA_QTD_VINCULAR_KG'),
        responsavel: header.indexOf('PREENCHA_RESPONSAVEL'),
        obs: header.indexOf('PREENCHA_OBSERVACOES'),
        origem: header.indexOf('ORIGEM_VINCULO_PADRAO_NAO_EDITAR'),
        op: header.indexOf('OP_NUMERO_REFERENCIA'),
        codMp: header.indexOf('MP_CODIGO_REFERENCIA')
    };

    const requiredIndexes = ['nunota', 'qtdVinc', 'origem', 'op', 'codMp'];
    const missing = requiredIndexes.filter(k => idx[k] < 0);
    if (missing.length) {
        console.error('Cabecalho invalido. Colunas obrigatorias ausentes:', missing.join(', '));
        process.exit(1);
    }

    const outHeaders = [
        'IDIPROC',
        'NUNOTA',
        'AD_CODPRODMP',
        'AD_LOTEFOR',
        'AD_QTDVINC',
        'AD_ORIGEMVINC',
        'RESPONSAVEL',
        'OBS',
        'STATUS_PENDENCIA_REFERENCIA',
        'NUMERO_NF_REFERENCIA'
    ];

    const rejectHeaders = [
        'OP_NUMERO_REFERENCIA',
        'STATUS_PENDENCIA_NAO_EDITAR',
        'MOTIVO_NAO_CARREGADO',
        'PREENCHA_NUNOTA_CORRETA',
        'MP_CODIGO_REFERENCIA',
        'PREENCHA_QTD_VINCULAR_KG',
        'PREENCHA_OBSERVACOES'
    ];

    const outLines = [outHeaders.map(csvEscape).join(';')];
    const rejectLines = [rejectHeaders.map(csvEscape).join(';')];

    const rowsData = [];
    const rowsValidasPorOp = new Map();

    for (let i = 1; i < lines.length; i++) {
        const row = parseCsvLine(lines[i]);

        const op = normalizeText(row[idx.op]);
        const nunota = normalizeText(row[idx.nunota]);
        const codMp = normalizeText(row[idx.codMp]);
        const origem = normalizeText(row[idx.origem] || 'RETROATIVO') || 'RETROATIVO';
        const loteFor = normalizeText(row[idx.loteFor]);
        const status = idx.status >= 0 ? normalizeText(row[idx.status]) : '';
        const numeroNf = idx.numeroNf >= 0 ? normalizeText(row[idx.numeroNf]) : '';
        const responsavel = idx.responsavel >= 0 ? normalizeText(row[idx.responsavel]) : '';
        const obs = idx.obs >= 0 ? normalizeText(row[idx.obs]) : '';
        const qtdRaw = normalizeText(row[idx.qtdVinc]);
        const qtdNum = parsePtNumber(qtdRaw);

        const base = {
            op,
            nunota,
            codMp,
            origem,
            loteFor,
            status,
            numeroNf,
            responsavel,
            obs,
            qtdRaw,
            qtdNum
        };
        rowsData.push(base);

        const opNum = Number(op);
        const isValida =
            !!op &&
            !!nunota &&
            !!codMp &&
            !!qtdRaw &&
            Number.isFinite(qtdNum) &&
            qtdNum > 0;

        if (isValida && Number.isInteger(opNum) && opNum > 0) {
            if (!rowsValidasPorOp.has(opNum)) rowsValidasPorOp.set(opNum, []);
            rowsValidasPorOp.get(opNum).push(base);
        }
    }

    let okCount = 0;
    let rejectCount = 0;
    let herancaCount = 0;

    for (const base of rowsData) {
        let op = base.op;
        let nunota = base.nunota;
        let codMp = base.codMp;
        let origem = base.origem;
        let loteFor = base.loteFor;
        let status = base.status;
        let numeroNf = base.numeroNf;
        let responsavel = base.responsavel;
        let obs = base.obs;
        let qtdRaw = base.qtdRaw;
        let qtdNum = base.qtdNum;

        const motivos = [];

        if (!op) motivos.push('OP_NUMERO_REFERENCIA vazio');
        if (!nunota) motivos.push('PREENCHA_NUNOTA_CORRETA vazio');
        if (!codMp) motivos.push('MP_CODIGO_REFERENCIA vazio');
        if (!qtdRaw) motivos.push('PREENCHA_QTD_VINCULAR_KG vazio');
        if (qtdRaw && !Number.isFinite(qtdNum)) motivos.push('PREENCHA_QTD_VINCULAR_KG invalido');
        if (Number.isFinite(qtdNum) && qtdNum <= 0) motivos.push('PREENCHA_QTD_VINCULAR_KG deve ser > 0');

        const opNum = Number(op);
        const podeHerdar =
            motivos.length > 0 &&
            Number.isInteger(opNum) &&
            herancaMap.has(opNum) &&
            String(status || '').toUpperCase().includes('OP SEM CONSUMO');

        if (podeHerdar) {
            const opOrigem = herancaMap.get(opNum);
            const origemRows = rowsValidasPorOp.get(opOrigem) || [];
            const rowOrigem = origemRows[0];

            if (rowOrigem) {
                nunota = nunota || rowOrigem.nunota;
                codMp = codMp || rowOrigem.codMp;
                loteFor = loteFor || rowOrigem.loteFor;
                if (!Number.isFinite(qtdNum) || qtdNum <= 0) {
                    qtdNum = rowOrigem.qtdNum;
                    qtdRaw = rowOrigem.qtdRaw;
                }

                const origemAtual = String(origem || '').trim();
                if (!origemAtual || origemAtual === 'RETROATIVO' || /^RETROATIVO_HERANCA_OP[_\s-]*\d+$/i.test(origemAtual)) {
                    origem = `OP DE ORIGEM ${opOrigem}`;
                }

                const obsHeranca = `MP herdada da OP ${opOrigem}; OP destino sem mov. 704/705/706 (baixa por apontamento).`;
                obs = obs ? `${obs} | ${obsHeranca}` : obsHeranca;

                motivos.length = 0;
                if (!nunota) motivos.push('PREENCHA_NUNOTA_CORRETA vazio (apos heranca)');
                if (!codMp) motivos.push('MP_CODIGO_REFERENCIA vazio (apos heranca)');
                if (!Number.isFinite(qtdNum) || qtdNum <= 0) motivos.push('PREENCHA_QTD_VINCULAR_KG invalido (apos heranca)');

                if (!motivos.length) herancaCount++;
            } else {
                motivos.push(`Sem linha valida de origem para heranca (OP ${opOrigem})`);
            }
        }

        if (motivos.length) {
            rejectCount++;
            rejectLines.push([
                op,
                status,
                motivos.join(' | '),
                nunota,
                codMp,
                qtdRaw,
                obs
            ].map(csvEscape).join(';'));
            continue;
        }

        okCount++;
        outLines.push([
            op,
            nunota,
            codMp,
            loteFor,
            asPtNumber(qtdNum, 3),
            origem,
            responsavel,
            obs,
            status,
            numeroNf
        ].map(csvEscape).join(';'));
    }

    const parsed = path.parse(inputPath);
    const outPath = path.join(parsed.dir, `${parsed.name}_RETORNO_CARGA.csv`);
    const rejectPath = path.join(parsed.dir, `${parsed.name}_NAO_CARREGADAS.csv`);

    fs.writeFileSync(outPath, '\uFEFF' + outLines.join('\r\n'), 'utf8');
    fs.writeFileSync(rejectPath, '\uFEFF' + rejectLines.join('\r\n'), 'utf8');

    console.log('Arquivo de entrada:', inputPath);
    console.log('Arquivo de carga gerado:', outPath);
    console.log('Arquivo de nao carregadas:', rejectPath);
    console.log('Linhas aptas para carga:', okCount);
    console.log('Linhas pendentes:', rejectCount);
    console.log('Linhas com heranca aplicada:', herancaCount);
}

main();