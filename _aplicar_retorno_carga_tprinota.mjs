import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import { executarSQL, salvarRegistro } from './sankhya-api.js';
import { obterToken } from './auth.js';

const ENTIDADES_TPRINOTA = ['InstanciaItemNota', 'InstancialItemNota', 'OrdemProducaoNota', 'NfOrdemProducao'];
const URL_GATEWAY = 'https://api.sankhya.com.br/gateway/v1/mge/service.sbr';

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

function normalize(v) {
    return v == null ? '' : String(v).trim();
}

function parsePtNumber(raw) {
    let s = normalize(raw);
    if (!s) return NaN;
    s = s.replace(/\s+/g, '');

    if (s.includes(',')) {
        s = s.replace(/\./g, '').replace(',', '.');
    }

    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
}

function sqlText(v) {
    const s = normalize(v);
    return `'${s.replace(/'/g, "''")}'`;
}

function xmlEscape(v) {
    return String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function buildSaveRecordXml(rootEntity, campos, keyFields) {
    const fieldList = Object.keys(campos).join(',');
    const localFieldsXml = Object.entries(campos)
        .map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`)
        .join('');

    const keyXml = keyFields
        .map(k => `<${k}>${xmlEscape(campos[k] ?? '')}</${k}>`)
        .join('');

    return `<serviceRequest serviceName="CRUDServiceProvider.saveRecord"><requestBody><dataSet rootEntity="${xmlEscape(rootEntity)}" includePresentationFields="S" parallelFields="false"><entity path=""><fieldset list="${xmlEscape(fieldList)}"/></entity><dataRow><localFields>${localFieldsXml}</localFields><key>${keyXml}</key></dataRow></dataSet></requestBody></serviceRequest>`;
}

async function saveByXml(rootEntity, campos, keyFields = ['IDIPROC', 'NUNOTA', 'SEQNOTA']) {
    const token = await obterToken();
    const appkey = process.env.SANKHYA_APPKEY;
    const xml = buildSaveRecordXml(rootEntity, campos, keyFields);

    const resp = await axios.post(URL_GATEWAY, xml, {
        params: { serviceName: 'CRUDServiceProvider.saveRecord', outputType: 'xml' },
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'text/xml',
            'X-Token': appkey
        }
    });

    const texto = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
    if (texto.includes('status="1"')) {
        return { ok: true, raw: texto };
    }
    return { ok: false, erro: texto.slice(0, 600) };
}

async function saveTprinotaXml(campos) {
    const erros = [];
    for (const entidade of ENTIDADES_TPRINOTA) {
        try {
            const r = await saveByXml(entidade, campos);
            if (r.ok) {
                return { ok: true, entidade, resposta: r.raw };
            }
            erros.push({ entidade, erro: r.erro || 'saveRecord xml sem status=1' });
        } catch (e) {
            erros.push({ entidade, erro: e.message });
        }
    }
    return { ok: false, erros };
}

async function saveTprinota(campos) {
    const erros = [];
    for (const entidade of ENTIDADES_TPRINOTA) {
        try {
            const r = await salvarRegistro(entidade, campos);
            return { ok: true, entidade, resposta: r };
        } catch (e) {
            erros.push({ entidade, erro: e.message });
        }
    }
    return { ok: false, erros };
}

async function getTprinota(idiproc, nunota, seqNota = 1) {
    const q = await executarSQL(`
        SELECT IDIPROC, NUNOTA, SEQNOTA, AD_CODPRODMP, AD_LOTEFOR, AD_QTDVINC, AD_ORIGEMVINC
        FROM TPRINOTA
        WHERE IDIPROC = ${Number(idiproc)}
          AND NUNOTA = ${Number(nunota)}
          AND SEQNOTA = ${Number(seqNota)}
    `);
    return q.registros || [];
}

async function upsertLinha({ idiproc, nunota, seqNota, codProdMp, loteFor, qtdVinc, origemVinc, dryRun }) {
    const before = await getTprinota(idiproc, nunota, seqNota);

    if (dryRun) {
        return {
            ok: true,
            dryRun: true,
            existed: before.length > 0,
            before,
            after: before,
            entidade: null
        };
    }

    let entidadeInsercao = null;

    if (!before.length) {
        let insertBase = await saveTprinota({
            IDIPROC: idiproc,
            NUNOTA: nunota,
            SEQNOTA: seqNota
        });

        if (!insertBase.ok) {
            insertBase = await saveTprinotaXml({
                IDIPROC: idiproc,
                NUNOTA: nunota,
                SEQNOTA: seqNota
            });
        }

        if (!insertBase.ok) {
            return {
                ok: false,
                etapa: 'insert-base',
                erros: insertBase.erros
            };
        }
        entidadeInsercao = insertBase.entidade;
    }

    let saveFull = await saveTprinota({
        IDIPROC: idiproc,
        NUNOTA: nunota,
        SEQNOTA: seqNota,
        AD_CODPRODMP: codProdMp,
        AD_LOTEFOR: loteFor,
        AD_QTDVINC: String(qtdVinc),
        AD_ORIGEMVINC: origemVinc
    });

    if (!saveFull.ok) {
        saveFull = await saveTprinotaXml({
            IDIPROC: idiproc,
            NUNOTA: nunota,
            SEQNOTA: seqNota,
            AD_CODPRODMP: codProdMp,
            AD_LOTEFOR: loteFor,
            AD_QTDVINC: String(qtdVinc),
            AD_ORIGEMVINC: origemVinc
        });
    }

    let entidadeUpdate = null;
    let saveFullErro = null;

    if (saveFull.ok) {
        entidadeUpdate = saveFull.entidade;
    } else {
        saveFullErro = saveFull.erros;

        // Fallback por SQL caso saveRecord com AD falhe.
        const loteSql = loteFor ? sqlText(loteFor) : 'NULL';
        const origemSql = origemVinc ? sqlText(origemVinc) : 'NULL';
        await executarSQL(`
            UPDATE TPRINOTA
               SET AD_CODPRODMP = ${Number(codProdMp)},
                   AD_LOTEFOR   = ${loteSql},
                   AD_QTDVINC   = ${Number(qtdVinc)},
                   AD_ORIGEMVINC= ${origemSql}
             WHERE IDIPROC = ${Number(idiproc)}
               AND NUNOTA  = ${Number(nunota)}
               AND SEQNOTA = ${Number(seqNota)}
        `);
    }

    const after = await getTprinota(idiproc, nunota, seqNota);
    if (!after.length) {
        return {
            ok: false,
            etapa: 'verify-after',
            erros: [{ erro: 'Linha nao encontrada apos tentativa de gravacao' }],
            saveFullErro
        };
    }

    return {
        ok: true,
        dryRun: false,
        existed: before.length > 0,
        before,
        after,
        entidade: entidadeUpdate || entidadeInsercao,
        saveFullErro
    };
}

async function main() {
    const csvArg = process.argv[2] || 'pendencias_ops_piloto_1164_1175_INCLUINDO_SEM_CONSUMO_PREENCHIMENTO_FACIL_RETORNO_CARGA.csv';
    const dryRun = !process.argv.includes('--apply');

    const csvPath = path.isAbsolute(csvArg) ? csvArg : path.join(process.cwd(), csvArg);
    if (!fs.existsSync(csvPath)) {
        console.error('Arquivo CSV nao encontrado:', csvPath);
        process.exit(1);
    }

    const raw = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter(l => l.trim() !== '');

    if (lines.length < 2) {
        console.error('CSV sem linhas de dados:', csvPath);
        process.exit(1);
    }

    const header = csvParseLine(lines[0]);
    const col = {
        idiproc: header.indexOf('IDIPROC'),
        nunota: header.indexOf('NUNOTA'),
        seqNota: header.indexOf('SEQNOTA'),
        codMp: header.indexOf('AD_CODPRODMP'),
        loteFor: header.indexOf('AD_LOTEFOR'),
        qtdVinc: header.indexOf('AD_QTDVINC'),
        origem: header.indexOf('AD_ORIGEMVINC')
    };

    const faltando = Object.entries(col).filter(([, idx]) => idx < 0).map(([k]) => k);
    if (faltando.length) {
        console.error('Cabecalho invalido. Colunas faltando:', faltando.join(', '));
        process.exit(1);
    }

    const resultados = [];
    let processadas = 0;
    let gravadas = 0;
    let erros = 0;

    for (let i = 1; i < lines.length; i++) {
        const row = csvParseLine(lines[i]);
        const idiproc = Number(normalize(row[col.idiproc]));
        const nunota = Number(normalize(row[col.nunota]));
        const seqNota = col.seqNota >= 0 ? Number(normalize(row[col.seqNota])) : 1;
        const codProdMp = Number(normalize(row[col.codMp]));
        const loteFor = normalize(row[col.loteFor]);
        const qtdVinc = parsePtNumber(row[col.qtdVinc]);
        const origemVinc = normalize(row[col.origem]) || 'RETROATIVO';

        processadas++;

        const invalid = [];
        if (!Number.isInteger(idiproc) || idiproc <= 0) invalid.push('IDIPROC invalido');
        if (!Number.isInteger(nunota) || nunota <= 0) invalid.push('NUNOTA invalido');
        if (!Number.isInteger(seqNota) || seqNota <= 0) invalid.push('SEQNOTA invalido');
        if (!Number.isInteger(codProdMp) || codProdMp <= 0) invalid.push('AD_CODPRODMP invalido');
        if (!Number.isFinite(qtdVinc) || qtdVinc <= 0) invalid.push('AD_QTDVINC invalido');

        if (invalid.length) {
            erros++;
            resultados.push({
                linha: i + 1,
                ok: false,
                idiproc,
                nunota,
                erro: invalid.join(' | ')
            });
            continue;
        }

        try {
            const r = await upsertLinha({
                idiproc,
                nunota,
                seqNota,
                codProdMp,
                loteFor,
                qtdVinc,
                origemVinc,
                dryRun
            });

            if (!r.ok) {
                erros++;
            } else if (!dryRun) {
                gravadas++;
            }

            resultados.push({
                linha: i + 1,
                idiproc,
                nunota,
                seqNota,
                ...r
            });
        } catch (e) {
            erros++;
            resultados.push({
                linha: i + 1,
                ok: false,
                idiproc,
                nunota,
                seqNota,
                erro: e.message
            });
        }
    }

    console.log('CSV:', csvPath);
    console.log('Modo:', dryRun ? 'DRY-RUN (sem gravar)' : 'APPLY (gravando no Sankhya)');
    console.log('Linhas processadas:', processadas);
    console.log('Linhas gravadas:', gravadas);
    console.log('Linhas com erro:', erros);
    console.log('Detalhes:');
    console.log(JSON.stringify(resultados, null, 2));

    if (erros > 0) process.exitCode = 2;
}

main().catch(err => {
    console.error('Erro fatal:', err.message);
    process.exit(1);
});