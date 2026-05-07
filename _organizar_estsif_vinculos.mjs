import fs from 'node:fs';
import path from 'node:path';
import { executarSQL } from './sankhya-api.js';

function csvParseLine(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];

        if (ch === '"') {
            const next = line[i + 1];
            if (inQuotes && next === '"') {
                cur += '"';
                i += 1;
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

function csvEscape(v) {
    const s = v == null ? '' : String(v);
    if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

function normalize(v) {
    return v == null ? '' : String(v).trim();
}

function parsePtNumber(raw) {
    let s = normalize(raw);
    if (!s) return NaN;

    s = s.replace(/\s+/g, '');

    if (/e[+-]?\d+$/i.test(s)) {
        const sci = Number(s.replace(',', '.'));
        return Number.isFinite(sci) ? sci : NaN;
    }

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

function firstInt(raw) {
    const s = normalize(raw);
    if (!s) return null;

    if (/e[+-]?\d+$/i.test(s)) {
        const n = Number(s.replace(',', '.'));
        if (!Number.isFinite(n) || n <= 0) return null;
        return Math.round(n);
    }

    if (/^\d+$/.test(s)) return Number(s);

    const parts = s.split('/').map(x => x.trim()).filter(Boolean);
    if (parts.length === 1 && /^\d+$/.test(parts[0])) return Number(parts[0]);

    return null;
}

function notaTokens(raw) {
    const s = normalize(raw);
    if (!s) return [];

    const out = [];

    function pushTokenCandidate(n) {
        if (!Number.isInteger(n) || n <= 0) return;
        out.push(n);

        const digits = String(n);
        // Alguns arquivos chegam com zeros de preenchimento (ex.: 109779000000).
        if (/^\d{10,}$/.test(digits) && /0{4,}$/.test(digits)) {
            const trimmed = digits.replace(/0+$/, '');
            const shortN = Number(trimmed);
            if (Number.isInteger(shortN) && shortN > 0 && trimmed.length >= 4) {
                out.push(shortN);
            }
        }
    }

    if (/e[+-]?\d+$/i.test(s)) {
        const n = Number(s.replace(',', '.'));
        if (Number.isFinite(n) && n > 0) {
            pushTokenCandidate(Math.round(n));
            return [...new Set(out)];
        }
        return [];
    }

    const parts = s.split('/').map(x => normalize(x)).filter(Boolean);

    for (const p of parts) {
        const digits = p.replace(/\D/g, '');
        if (!digits) continue;

        // Excel costuma colar duas notas de 4 digitos sem separador: 58715872 => 5871/5872.
        if (/^\d{8}$/.test(digits)) {
            const a = Number(digits.slice(0, 4));
            const b = Number(digits.slice(4, 8));
            if (Number.isInteger(a) && a > 0 && Number.isInteger(b) && b > 0) {
                pushTokenCandidate(a);
                pushTokenCandidate(b);
                continue;
            }
        }

        const n = Number(digits);
        pushTokenCandidate(n);
    }

    return [...new Set(out)];
}

function normLote(raw) {
    return normalize(raw).toUpperCase();
}

function parseHerancaOp(origem, obs) {
    const tests = [normalize(origem), normalize(obs)];

    for (const t of tests) {
        if (!t) continue;

        let m = t.match(/HERANCA_OP[_\s-]*(\d+)/i);
        if (m) return Number(m[1]);

        m = t.match(/OP\s+DE\s+ORIGEM\s+(\d+)/i);
        if (m) return Number(m[1]);

        m = t.match(/MP\s+herdada\s+da\s+OP\s+(\d+)/i);
        if (m) return Number(m[1]);
    }

    return null;
}

function normalizeOrigem(raw) {
    const s = normalize(raw);
    if (!s) return '';

    let m = s.match(/^RETROATIVO_HERANCA_OP[_\s-]*(\d+)$/i);
    if (m) return `OP DE ORIGEM ${m[1]}`;

    m = s.match(/^HERANCA_OP[_\s-]*(\d+)$/i);
    if (m) return `OP DE ORIGEM ${m[1]}`;

    if (/^RETROATIVO$/i.test(s)) return 'RETROATIVO';

    return s;
}

function pickHeaderIndex(header, names) {
    for (const n of names) {
        const idx = header.findIndex(h => normalize(h).toUpperCase() === normalize(n).toUpperCase());
        if (idx >= 0) return idx;
    }
    return -1;
}

function sqlText(v) {
    return `'${String(v).replace(/'/g, "''")}'`;
}

const cacheOp = new Map();
const cacheConsumo = new Map();
const cacheNunota = new Map();
const cacheCand = new Map();

async function getOpInfo(op) {
    if (cacheOp.has(op)) return cacheOp.get(op);

    const q = await executarSQL(`
        SELECT TOP 1
               P.IDIPROC,
               PA.CODPRODPA,
               PR.DESCRPROD AS PRODUTO_ACABADO,
               PA.NROLOTE AS LOTE_PA
        FROM TPRIPROC P
        JOIN TPRIPA PA ON PA.IDIPROC = P.IDIPROC
        LEFT JOIN TGFPRO PR ON PR.CODPROD = PA.CODPRODPA
        WHERE P.IDIPROC = ${Number(op)}
        ORDER BY P.DHINST DESC
    `);

    const r = (q.registros || [])[0] || null;
    cacheOp.set(op, r);
    return r;
}

async function getConsumo(op, codMp) {
    const key = `${op}|${codMp}`;
    if (cacheConsumo.has(key)) return cacheConsumo.get(key);

    const q = await executarSQL(`
        SELECT SUM(CAST(I.QTDNEG AS FLOAT)) AS QTD
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        WHERE C.IDIPROC = ${Number(op)}
          AND I.CODPROD = ${Number(codMp)}
          AND C.CODTIPOPER IN (704,705,706,800)
    `);

    const qtd = Number((q.registros || [])[0]?.QTD || 0);
    cacheConsumo.set(key, qtd);
    return qtd;
}

async function getNunotaInfo(nunota) {
    if (cacheNunota.has(nunota)) return cacheNunota.get(nunota);

    const q = await executarSQL(`
        SELECT TOP 1
               C.NUNOTA,
               C.NUMNOTA,
               C.DTNEG,
               C.CODTIPOPER,
               C.TIPMOV,
               ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO,
               PAR.CGC_CPF AS CNPJ
        FROM TGFCAB C
        LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
        WHERE C.NUNOTA = ${Number(nunota)}
    `);

    const r = (q.registros || [])[0] || null;
    cacheNunota.set(nunota, r);
    return r;
}

async function getCandidatosNota(nota, codMp, loteFor) {
    const key = `${nota}|${codMp || ''}|${loteFor || ''}`;
    if (cacheCand.has(key)) return cacheCand.get(key);

    let where = `C.NUMNOTA = ${Number(nota)}`;
    if (Number.isInteger(codMp) && codMp > 0) {
        where += ` AND I.CODPROD = ${Number(codMp)}`;
    }

    if (loteFor) {
        const lote = normLote(loteFor);
        where += ` AND UPPER(LTRIM(RTRIM(ISNULL(I.CONTROLE,'')))) = ${sqlText(lote)}`;
    }

    const q = await executarSQL(`
        SELECT TOP 50
               C.NUNOTA,
               C.NUMNOTA,
               C.DTNEG,
               C.TIPMOV,
               C.CODTIPOPER,
               I.CODPROD,
               I.CONTROLE,
               ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA AND I.SEQUENCIA > 0
        LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
        WHERE ${where}
        ORDER BY C.DTNEG DESC, C.NUNOTA DESC
    `);

    const rows = q.registros || [];
    cacheCand.set(key, rows);
    return rows;
}

async function resolverNunotaPorNota({ notaRaw, codMp, loteFor }) {
    const notas = notaTokens(notaRaw);
    if (!notas.length) {
        return { nunota: null, fornecedor: '', motivo: 'NOTA vazia/invalidada' };
    }

    const candidatosMap = new Map();
    const porNota = [];

    for (const nota of notas) {
        let cand = await getCandidatosNota(nota, codMp, loteFor);

        if (!cand.length && Number.isInteger(codMp) && codMp > 0 && loteFor) {
            cand = await getCandidatosNota(nota, codMp, '');
        }

        if (!cand.length) {
            cand = await getCandidatosNota(nota, null, '');
        }

        porNota.push({ nota, cand });

        for (const c of cand) {
            candidatosMap.set(String(c.NUNOTA), c);
        }
    }

    const candidatos = [...candidatosMap.values()];

    if (notas.length > 1) {
        const unicosPorNota = porNota.every(x => x.cand.length === 1);
        if (unicosPorNota) {
            const nunotas = [...new Set(porNota.map(x => Number(x.cand[0].NUNOTA)).filter(Boolean))];
            if (nunotas.length > 1) {
                return {
                    nunota: null,
                    fornecedor: '',
                    motivo: `NOTA multipla (${notas.join('/')}) requer desdobramento em ${nunotas.length} linhas`
                };
            }
            if (nunotas.length === 1) {
                const c = porNota[0].cand[0];
                return {
                    nunota: Number(nunotas[0]),
                    fornecedor: normalize(c.PARCEIRO),
                    motivo: 'NUNOTA resolvida por NOTA multipla com mesmo documento'
                };
            }
        }
    }

    if (candidatos.length === 1) {
        return {
            nunota: Number(candidatos[0].NUNOTA),
            fornecedor: normalize(candidatos[0].PARCEIRO),
            motivo: 'NUNOTA resolvida por NOTA'
        };
    }

    if (!candidatos.length) {
        return { nunota: null, fornecedor: '', motivo: 'Sem candidato de NUNOTA para a NOTA' };
    }

    return { nunota: null, fornecedor: '', motivo: `NUNOTA ambigua (${candidatos.length} candidatos)` };
}

function parseArgs(argv) {
    const inputArg = argv[2] || 'ESTSIF.csv';
    const outArg = argv.find(a => String(a).startsWith('--outdir='));

    return {
        input: inputArg,
        outdir: outArg ? String(outArg).slice('--outdir='.length) : ''
    };
}

async function main() {
    const args = parseArgs(process.argv);
    const inputPath = path.isAbsolute(args.input) ? args.input : path.join(process.cwd(), args.input);

    if (!fs.existsSync(inputPath)) {
        console.error('Arquivo nao encontrado:', inputPath);
        process.exit(1);
    }

    const outDir = args.outdir
        ? (path.isAbsolute(args.outdir) ? args.outdir : path.join(process.cwd(), args.outdir))
        : path.dirname(inputPath);

    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

    const raw = fs.readFileSync(inputPath, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter(l => l.trim() !== '');

    if (lines.length < 2) {
        console.error('CSV sem dados:', inputPath);
        process.exit(1);
    }

    const header = csvParseLine(lines[0]);
    const col = {
        op: pickHeaderIndex(header, ['OP']),
        nunota: pickHeaderIndex(header, ['NUNOTA']),
        nota: pickHeaderIndex(header, ['NOTA']),
        codMp: pickHeaderIndex(header, ['AD_CODPRODMP']),
        produtoAcabado: pickHeaderIndex(header, ['Produto acabado', 'PRODUTO ACABADO']),
        loteFor: pickHeaderIndex(header, ['AD_LOTEFOR']),
        fornecedor: pickHeaderIndex(header, ['FORNECEDOR']),
        qtdVinc: pickHeaderIndex(header, ['AD_QTDVINC']),
        origem: pickHeaderIndex(header, ['AD_ORIGEMVINC']),
        responsavel: pickHeaderIndex(header, ['RESPONSAVEL']),
        obs: pickHeaderIndex(header, ['OBS']),
        statusRef: pickHeaderIndex(header, ['STATUS_PENDENCIA_REFERENCIA']),
        nfRef: pickHeaderIndex(header, ['NUMERO_NF_REFERENCIA'])
    };

    const req = ['op', 'nunota', 'nota', 'codMp', 'loteFor', 'qtdVinc', 'origem', 'obs'];
    const missingReq = req.filter(k => col[k] < 0);
    if (missingReq.length) {
        console.error('Cabecalho invalido. Colunas obrigatorias faltando:', missingReq.join(', '));
        process.exit(1);
    }

    const organizadaHeaders = [
        ...header,
        'RES_NUNOTA',
        'RES_CODMP',
        'RES_PRODUTO_ACABADO',
        'RES_FORNECEDOR',
        'RES_QTDVINC',
        'RES_ORIGEMVINC',
        'RES_STATUS',
        'RES_MOTIVO'
    ];

    const cargaHeaders = [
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

    const pendHeaders = [
        'OP',
        'NUNOTA',
        'NOTA',
        'AD_CODPRODMP',
        'AD_LOTEFOR',
        'AD_QTDVINC',
        'AD_ORIGEMVINC',
        'RES_MOTIVO',
        'OBS'
    ];

    const organizada = [organizadaHeaders.map(csvEscape).join(';')];
    const carga = [cargaHeaders.map(csvEscape).join(';')];
    const pend = [pendHeaders.map(csvEscape).join(';')];

    let total = 0;
    let prontas = 0;
    let pendentes = 0;
    let resolvidasNunota = 0;
    let preenchidasQtd = 0;

    for (let i = 1; i < lines.length; i += 1) {
        const row = csvParseLine(lines[i]);
        const opRaw = normalize(row[col.op]);
        if (!opRaw) continue;

        total += 1;

        const op = Number(opRaw);
        const nunotaOrig = normalize(row[col.nunota]);
        const notaOrig = normalize(row[col.nota]);
        const codMpOrig = normalize(row[col.codMp]);
        const produtoOrig = col.produtoAcabado >= 0 ? normalize(row[col.produtoAcabado]) : '';
        const loteFor = normalize(row[col.loteFor]);
        const fornecedorOrig = col.fornecedor >= 0 ? normalize(row[col.fornecedor]) : '';
        const qtdOrig = normalize(row[col.qtdVinc]);
        const origemOrig = normalize(row[col.origem]);
        const resp = col.responsavel >= 0 ? normalize(row[col.responsavel]) : '';
        let obs = col.obs >= 0 ? normalize(row[col.obs]) : '';
        const statusRef = col.statusRef >= 0 ? normalize(row[col.statusRef]) : '';
        const nfRef = col.nfRef >= 0 ? normalize(row[col.nfRef]) : '';

        const motivos = [];

        const codMpSingle = firstInt(codMpOrig);
        if (!codMpSingle) motivos.push('AD_CODPRODMP multiplo/invalido');

        let nunotaRes = firstInt(nunotaOrig);
        let fornecedorRes = fornecedorOrig;

        if (!nunotaRes) {
            const resolv = await resolverNunotaPorNota({ notaRaw: notaOrig, codMp: codMpSingle, loteFor });
            if (resolv.nunota) {
                nunotaRes = resolv.nunota;
                resolvidasNunota += 1;
                if (!fornecedorRes && resolv.fornecedor) fornecedorRes = resolv.fornecedor;
            } else {
                motivos.push(resolv.motivo);
            }
        }

        if (!fornecedorRes && nunotaRes) {
            const ni = await getNunotaInfo(nunotaRes);
            if (ni?.PARCEIRO) fornecedorRes = normalize(ni.PARCEIRO);
        }

        let produtoRes = produtoOrig;
        const opInfo = Number.isInteger(op) && op > 0 ? await getOpInfo(op) : null;
        if (!produtoRes && opInfo?.CODPRODPA) {
            produtoRes = `${opInfo.CODPRODPA} - ${normalize(opInfo.PRODUTO_ACABADO)}`;
        }

        let qtdNum = parsePtNumber(qtdOrig);
        let origemRes = normalizeOrigem(origemOrig) || 'RETROATIVO';

        if (!Number.isFinite(qtdNum) || qtdNum <= 0) {
            if (Number.isInteger(op) && op > 0 && Number.isInteger(codMpSingle) && codMpSingle > 0) {
                qtdNum = await getConsumo(op, codMpSingle);

                if (!Number.isFinite(qtdNum) || qtdNum <= 0) {
                    const opHeranca = parseHerancaOp(origemOrig, obs);
                    if (Number.isInteger(opHeranca) && opHeranca > 0) {
                        const qtdHeranca = await getConsumo(opHeranca, codMpSingle);
                        if (Number.isFinite(qtdHeranca) && qtdHeranca > 0) {
                            qtdNum = qtdHeranca;
                            origemRes = `OP DE ORIGEM ${opHeranca}`;
                            const obsHeranca = `MP herdada da OP ${opHeranca}; OP destino sem mov. 704/705/706 (baixa por apontamento).`;
                            if (!obs.toUpperCase().includes('HERDADA DA OP')) {
                                obs = obs ? `${obs} | ${obsHeranca}` : obsHeranca;
                            }
                        }
                    }
                }

                if (Number.isFinite(qtdNum) && qtdNum > 0) {
                    preenchidasQtd += 1;
                } else {
                    motivos.push('Nao foi possivel calcular AD_QTDVINC automaticamente');
                }
            } else {
                motivos.push('Sem dados para calcular AD_QTDVINC');
            }
        }

        if (!Number.isInteger(op) || op <= 0) motivos.push('OP invalida');
        if (!Number.isInteger(nunotaRes) || nunotaRes <= 0) motivos.push('NUNOTA nao resolvida');
        if (!Number.isInteger(codMpSingle) || codMpSingle <= 0) motivos.push('AD_CODPRODMP nao resolvido');
        if (!Number.isFinite(qtdNum) || qtdNum <= 0) motivos.push('AD_QTDVINC nao resolvido');

        const pronta = motivos.length === 0;
        const qtdResTxt = Number.isFinite(qtdNum) && qtdNum > 0 ? asPtNumber(qtdNum, 3) : '';

        if (pronta) {
            prontas += 1;
            carga.push([
                op,
                nunotaRes,
                codMpSingle,
                loteFor,
                qtdResTxt,
                origemRes,
                resp,
                obs,
                statusRef,
                nfRef || notaOrig
            ].map(csvEscape).join(';'));
        } else {
            pendentes += 1;
            pend.push([
                opRaw,
                nunotaOrig,
                notaOrig,
                codMpOrig,
                loteFor,
                qtdOrig,
                origemOrig,
                motivos.join(' | '),
                obs
            ].map(csvEscape).join(';'));
        }

        const outRow = [
            ...row,
            nunotaRes || '',
            codMpSingle || '',
            produtoRes,
            fornecedorRes,
            qtdResTxt,
            origemRes,
            pronta ? 'PRONTA_CARGA' : 'PENDENTE_DADOS',
            pronta ? '' : motivos.join(' | ')
        ];
        organizada.push(outRow.map(csvEscape).join(';'));
    }

    const parsed = path.parse(inputPath);
    const organizadaPath = path.join(outDir, `${parsed.name}_ORGANIZADA.csv`);
    const cargaPath = path.join(outDir, `${parsed.name}_PARA_CARGA.csv`);
    const pendPath = path.join(outDir, `${parsed.name}_PENDENCIAS.csv`);

    fs.writeFileSync(organizadaPath, '\uFEFF' + organizada.join('\r\n'), 'utf8');
    fs.writeFileSync(cargaPath, '\uFEFF' + carga.join('\r\n'), 'utf8');
    fs.writeFileSync(pendPath, '\uFEFF' + pend.join('\r\n'), 'utf8');

    console.log('Entrada:', inputPath);
    console.log('Saida organizada:', organizadaPath);
    console.log('Saida para carga:', cargaPath);
    console.log('Saida pendencias:', pendPath);
    console.log('Total OPs processadas:', total);
    console.log('Linhas prontas para carga:', prontas);
    console.log('Linhas com pendencia:', pendentes);
    console.log('NUNOTA resolvida automaticamente:', resolvidasNunota);
    console.log('AD_QTDVINC preenchida automaticamente:', preenchidasQtd);
}

main().catch(err => {
    console.error('Erro fatal:', err.message);
    process.exit(1);
});
