/** Questionários de exemplo para começar um projeto. */
export const TEMPLATES: Record<string, { label: string; schema: Record<string, unknown> }> = {
  blank: {
    label: "Em branco",
    schema: {
      title: "Meu questionário",
      description: "",
      type: "object",
      properties: {
        resumo: { type: "string", title: "Resumo", description: "Resuma o conteúdo em até 3 frases." },
      },
    },
  },
  contratos: {
    label: "Documentos comerciais (com condicionais)",
    schema: {
      title: "Análise de documentos comerciais",
      description: "Documentos comerciais de fornecedores (contratos, notas fiscais e propostas).",
      type: "object",
      required: ["tipo_documento"],
      properties: {
        tipo_documento: {
          type: "string",
          title: "Tipo de documento",
          description: "Que tipo de documento é este?",
          enum: ["contrato", "nota_fiscal", "proposta", "outro"],
        },
        empresa: { type: "string", title: "Empresa", description: "Qual é a empresa fornecedora / emissora?" },
        data_documento: {
          type: "string",
          format: "date",
          title: "Data",
          description: "Data de emissão ou assinatura do documento.",
        },
      },
      allOf: [
        {
          if: { properties: { tipo_documento: { enum: ["contrato", "nota_fiscal", "proposta"] } }, required: ["tipo_documento"] },
          then: {
            properties: {
              valor_total: {
                type: "number",
                minimum: 0,
                title: "Valor total (R$)",
                description: "Qual o valor total do documento, em reais?",
                "x-critical": true,
              },
            },
          },
        },
        {
          if: { properties: { tipo_documento: { const: "contrato" } }, required: ["tipo_documento"] },
          then: {
            properties: {
              tem_multa: {
                type: "boolean",
                title: "Tem multa por rescisão?",
                description: "O contrato prevê multa por rescisão antecipada?",
              },
              vigencia_meses: { type: "integer", minimum: 1, title: "Vigência (meses)", description: "Qual a vigência do contrato em meses?" },
            },
            allOf: [
              {
                if: { properties: { tem_multa: { const: true } }, required: ["tem_multa"] },
                then: {
                  properties: {
                    multa: {
                      type: "object",
                      title: "Detalhes da multa",
                      description: "Detalhe a multa por rescisão.",
                      properties: {
                        percentual: { type: "number", title: "Percentual (%)" },
                        base_calculo: { type: "string", title: "Base de cálculo" },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  },
  reunioes: {
    label: "Reuniões e entrevistas (áudio/vídeo)",
    schema: {
      title: "Análise de reuniões",
      description: "Gravações de reuniões com clientes.",
      type: "object",
      required: ["houve_decisao"],
      properties: {
        assunto: { type: "string", title: "Assunto", description: "Qual o assunto principal da reunião?" },
        sentimento: {
          type: "string",
          title: "Sentimento do cliente",
          description: "Qual o sentimento geral do cliente ao longo da conversa?",
          enum: ["positivo", "neutro", "negativo"],
        },
        temas: {
          type: "array",
          title: "Temas",
          description: "Quais temas foram discutidos?",
          items: { type: "string", enum: ["preço", "prazo", "suporte", "qualidade", "concorrência", "outro"] },
        },
        houve_decisao: { type: "boolean", title: "Houve decisão?", description: "Alguma decisão foi tomada na reunião?" },
      },
      if: { properties: { houve_decisao: { const: true } }, required: ["houve_decisao"] },
      then: {
        properties: {
          decisoes: {
            type: "array",
            title: "Decisões",
            description: "Liste as decisões tomadas, com responsável e prazo quando mencionados.",
            items: {
              type: "object",
              properties: {
                decisao: { type: "string", title: "Decisão" },
                responsavel: { type: "string", title: "Responsável" },
                prazo: { type: "string", title: "Prazo" },
              },
              required: ["decisao"],
            },
          },
        },
      },
    },
  },
};
