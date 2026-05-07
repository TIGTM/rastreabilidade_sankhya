import fs from 'node:fs';
import path from 'node:path';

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

function esc(v) {
    const s = v == null ? '' : String(v);
    if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

function readLatestBaseCsv(dir) {
    const files = fs.readdirSync(dir)
        .filter(f => /^pendencias_retroativo_90d_\d{8}_\d{8}\.csv$/i.test(f))
        .map(f => ({
            name: f,
            full: path.join(dir, f),
            mtime: fs.statSync(path.join(dir, f)).mtimeMs
        }))
        .sort((a, b) => b.mtime - a.mtime);

    if (!files.length) {
        throw new Error('Nao encontrei arquivo base pendencias_retroativo_90d_YYYYMMDD_YYYYMMDD.csv');
    }

    return files[0].full;
}

function idx(headers, name) {
    const i = headers.indexOf(name);
    if (i < 0) throw new Error(`Coluna nao encontrada: ${name}`);
    return i;
}

function val(row, index) {
    return row[index] ?? '';
}

function main() {
    const dir = process.cwd();
    const inFile = readLatestBaseCsv(dir);
    const raw = fs.readFileSync(inFile, 'utf8').replace(/^\uFEFF/, '');
    const rows = parseCsvSemicolon(raw);
    if (rows.length < 2) throw new Error('Arquivo CSV sem dados para transformar.');

    const h = rows[0];

    const iStatus = idx(h, 'Status da Pendencia');
    const iOp = idx(h, 'Numero da OP');
    const iLoteOp = idx(h, 'Lote da OP');
    const iCodMp = idx(h, 'Codigo da MP');
    const iNomeMp = idx(h, 'Nome da Materia-Prima');
    const iQtd90 = idx(h, 'Quantidade Consumida (KG) - 90 dias');
    const iApt = idx(h, 'Qtd de Apontamentos');
    const iPriBaixa = idx(h, 'Primeira Baixa');
    const iUltBaixa = idx(h, 'Ultima Baixa');
    const iNunotaV = idx(h, 'NUNOTA ja vinculada na OP (se houver)');
    const iNumNotaV = idx(h, 'Numero da NF ja vinculada (se houver)');
    const iFornecedorV = idx(h, 'Fornecedor da NF ja vinculada (se houver)');
    const iCnpjV = idx(h, 'CNPJ Fornecedor ja vinculado (se houver)');
    const iSugQtd = idx(h, 'Quantidade Vinculada (KG) (PREENCHER)');

    const outHeadersFacil = [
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
        'QTD_CONSUMIDA_90D_KG_REFERENCIA',
        'QTD_APONTAMENTOS_REFERENCIA',
        'PRIMEIRA_BAIXA_REFERENCIA',
        'ULTIMA_BAIXA_REFERENCIA',
        'NUNOTA_JA_VINCULADA_REFERENCIA',
        'NUMERO_NF_JA_VINCULADA_REFERENCIA',
        'FORNECEDOR_JA_VINCULADO_REFERENCIA',
        'CNPJ_JA_VINCULADO_REFERENCIA',
        'REGRA_QTD_NAO_EDITAR'
    ];

    const outHeadersRetorno = [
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

    const outFacil = [outHeadersFacil.join(';')];
    const outRetorno = [outHeadersRetorno.join(';')];

    for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row || !row.length) continue;

        const status = val(row, iStatus);
        const prioridade = String(status).includes('SEM VINCULO') ? 'ALTA' : 'MEDIA';
        const qtdSugerida = val(row, iSugQtd) || val(row, iQtd90) || '';

        const facilLine = [
            status,
            prioridade,
            '',
            '',
            '',
            '',
            '',
            '',
            qtdSugerida,
            '',
            '',
            'RETROATIVO',
            val(row, iOp),
            val(row, iLoteOp),
            val(row, iCodMp),
            val(row, iNomeMp),
            val(row, iQtd90),
            val(row, iApt),
            val(row, iPriBaixa),
            val(row, iUltBaixa),
            val(row, iNunotaV),
            val(row, iNumNotaV),
            val(row, iFornecedorV),
            val(row, iCnpjV),
            'QTD_VINCULAR deve ser <= QTD_CONSUMIDA_90D'
        ];

        const retornoLine = [
            val(row, iOp),
            '',
            val(row, iCodMp),
            '',
            qtdSugerida,
            'RETROATIVO',
            '',
            '',
            status,
            val(row, iNumNotaV)
        ];

        outFacil.push(facilLine.map(esc).join(';'));
        outRetorno.push(retornoLine.map(esc).join(';'));
    }

    const baseName = path.basename(inFile, '.csv');
    const outFacilFile = path.join(dir, `${baseName}_PREENCHIMENTO_FACIL.csv`);
    const outRetornoFile = path.join(dir, `${baseName}_RETORNO_CARGA.csv`);

    fs.writeFileSync(outFacilFile, '\uFEFF' + outFacil.join('\r\n'), 'utf8');
    fs.writeFileSync(outRetornoFile, '\uFEFF' + outRetorno.join('\r\n'), 'utf8');

    console.log(`Base: ${inFile}`);
    console.log(`Gerado (facil): ${outFacilFile}`);
    console.log(`Gerado (retorno): ${outRetornoFile}`);
    console.log(`Linhas de dados: ${rows.length - 1}`);
}

main();
