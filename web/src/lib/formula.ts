/**
 * Injeção de fórmula em planilha: uma célula que começa com "=", "+", "-", "@", tab ou CR vira fórmula quando
 * alguém abre o CSV no Excel ou no Google Sheets (ex.: `=HYPERLINK(...)` com dado de quem preencheu o
 * documento). A célula ganha um apóstrofo na frente, que a planilha mostra como texto e não executa.
 *
 * Número puro ("-12,5", "+3", "-0.5") não é fórmula e sai como está, para a planilha e o Booster continuarem
 * lendo número negativo.
 */
const COMECO_PERIGOSO = /^[=+\-@\t\r]/;
const NUMERO = /^[+-]?\d+(?:[.,]\d+)?$/;

export const neutralizarFormula = (valor: string) => (COMECO_PERIGOSO.test(valor) && !NUMERO.test(valor) ? `'${valor}` : valor);
