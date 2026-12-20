import { count } from 'drizzle-orm';
import { db } from './index.ts';
import {
  banners,
  categories,
  paymentConditions,
  priceTables,
  products,
  supplierSettings,
  syncLogs,
} from './schema.ts';

let seededOnce = false;

export async function ensureInitialSeed(): Promise<void> {
  if (seededOnce) return;

  try {
    // 1. Ensure singleton supplier_settings row (id = 1)
    const existingSettings = await db.select({ total: count() }).from(supplierSettings);
    if ((existingSettings[0]?.total ?? 0) === 0) {
      await db.insert(supplierSettings).values({
        companyName: 'Vértice Distribuidora B2B',
        legalName: 'Vértice Comércio e Distribuição Industrial Ltda',
        cnpj: '12.345.678/0001-95',
        phone: '(11) 3542-8900',
        whatsapp: '5511987654321',
        email: 'comercial@verticeb2b.com.br',
        address: 'Av. das Nações Industriais, 1450 - Galpão 4, Barueri - SP',
        website: 'https://verticeb2b.com.br',
        socialLinks: {
          instagram: 'https://instagram.com/verticeb2b',
          linkedin: 'https://linkedin.com/company/verticeb2b',
        },
      });
    }

    // 2. Ensure Price Tables
    const existingTables = await db.select({ total: count() }).from(priceTables);
    if ((existingTables[0]?.total ?? 0) === 0) {
      await db.insert(priceTables).values([
        { id: 'padrao', name: 'Tabela Comercial Padrão', discountPercent: '0.00', active: true, source: 'local' },
        { id: 'atacado', name: 'Tabela Atacado (-8%)', discountPercent: '8.00', active: true, source: 'local' },
        { id: 'distribuidor', name: 'Tabela Distribuidor (-15%)', discountPercent: '15.00', active: true, source: 'local' },
      ]);
    }

    // 3. Ensure Payment Conditions (standard VHSYS commercial terms)
    const existingConds = await db.select({ total: count() }).from(paymentConditions);
    if ((existingConds[0]?.total ?? 0) === 0) {
      await db.insert(paymentConditions).values([
        {
          id: 'avista_pix',
          name: 'À vista (PIX / Transferência)',
          type: 'avista',
          installments: 1,
          daysInterval: 0,
          firstDueDays: 0,
          active: true,
          source: 'erp_default',
        },
        {
          id: 'boleto_14d',
          name: 'Boleto 14 dias',
          type: 'aprazo',
          installments: 1,
          daysInterval: 0,
          firstDueDays: 14,
          active: true,
          source: 'erp_default',
        },
        {
          id: 'boleto_28_56',
          name: 'Parcelado 2x (28 / 56 dias)',
          type: 'parcelado',
          installments: 2,
          daysInterval: 28,
          firstDueDays: 28,
          active: true,
          source: 'erp_default',
        },
        {
          id: 'boleto_30_60_90',
          name: 'Parcelado 3x (30 / 60 / 90 dias)',
          type: 'parcelado',
          installments: 3,
          daysInterval: 30,
          firstDueDays: 30,
          active: true,
          source: 'erp_default',
        },
      ]);
    }

    // 4. Ensure Categories
    const existingCats = await db.select({ total: count() }).from(categories);
    let catMap: Record<string, number> = {};
    if ((existingCats[0]?.total ?? 0) === 0) {
      const insertedCats = await db
        .insert(categories)
        .values([
          { name: 'Ferramentas Profissionais', slug: 'ferramentas-profissionais', sortOrder: 1 },
          { name: 'Embalagens & Logística', slug: 'embalagens-logistica', sortOrder: 2 },
          { name: 'EPI & Segurança', slug: 'epi-seguranca', sortOrder: 3 },
          { name: 'Iluminação Técnica LED', slug: 'iluminacao-led', sortOrder: 4 },
        ])
        .returning();
      for (const c of insertedCats) {
        catMap[c.slug] = c.id;
      }
    } else {
      const allCats = await db.select().from(categories);
      for (const c of allCats) {
        catMap[c.slug] = c.id;
      }
    }

    // 5. Ensure Promotional Banners using our generated assets
    const existingBanners = await db.select({ total: count() }).from(banners);
    if ((existingBanners[0]?.total ?? 0) === 0) {
      await db.insert(banners).values([
        {
          title: 'Abastecimento B2B com Envio Direto ao ERP',
          description: 'Consulte preços da sua tabela comercial, monte pedidos em segundos e acompanhe o faturamento pelo VHSYS.',
          imageUrl: '/src/assets/images/banner_atacado_logistica_1797545403254.jpg',
          linkType: 'category',
          linkTarget: String(catMap['embalagens-logistica'] ?? ''),
          active: true,
          sortOrder: 1,
        },
        {
          title: 'Linha Industrial & Condições Parceladas',
          description: 'Ferramentas Brushless, kits de manutenção e suprimentos técnicos com faturamento em até 30/60/90 dias.',
          imageUrl: '/src/assets/images/banner_condicoes_comerciais_1797545403330.jpg',
          linkType: 'category',
          linkTarget: String(catMap['ferramentas-profissionais'] ?? ''),
          active: true,
          sortOrder: 2,
        },
      ]);
    }

    // 6. Ensure Initial Catalog Products (replaced/updated automatically on live VHSYS sync)
    const existingProducts = await db.select({ total: count() }).from(products);
    if ((existingProducts[0]?.total ?? 0) === 0) {
      await db.insert(products).values([
        {
          sku: 'FER-20V-BRU',
          reference: 'VRT-8810',
          name: 'Kit Parafusadeira e Furadeira de Impacto Brushless 20V',
          shortDescription: 'Motor sem escovas de alto torque, 2 baterias 5.0Ah, carregador bivolt e maleta técnica.',
          fullDescription:
            'Conjunto profissional desenvolvido para linhas de montagem, manutenção predial e instalações industriais. Motor Brushless de alta durabilidade com torque máximo de 70 Nm, mandril metálico de aperto rápido 13 mm, controle eletrônico de velocidade e duas baterias íon-lítio 20V 5.0Ah.',
          categoryId: catMap['ferramentas-profissionais'] ?? null,
          basePrice: '1289.90',
          tablePrices: { padrao: 1289.9, atacado: 1186.7, distribuidor: 1096.4 },
          unit: 'KIT',
          packInfo: 'Maleta c/ 2 máquinas + 2 baterias',
          stockQty: 42,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_ferramenta_industrial_1797545403560.jpg',
          galleryUrls: ['/src/assets/images/prod_ferramenta_industrial_1797545403560.jpg'],
          active: true,
          minQty: 1,
        },
        {
          sku: 'EMB-KRF-4030',
          reference: 'VRT-4030',
          name: 'Caixa Papelão Ondulado Kraft Parede Dupla 40x30x30cm',
          shortDescription: 'Fardo com 25 caixas reforçadas BC para expedição logística e armazenagem paletizada.',
          fullDescription:
            'Caixas em papelão ondulado onda dupla (BC) gramatura 580 g/m², resistentes à compressão de empilhamento em centros de distribuição e transporte rodoviário. Fornecida desmontada em fardos cintados para otimização de estoque.',
          categoryId: catMap['embalagens-logistica'] ?? null,
          basePrice: '184.50',
          tablePrices: { padrao: 184.5, atacado: 169.74, distribuidor: 156.82 },
          unit: 'FD 25UN',
          packInfo: 'Fardo fechado com 25 unidades',
          stockQty: 310,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_embalagem_kraft_1797545404310.jpg',
          galleryUrls: ['/src/assets/images/prod_embalagem_kraft_1797545404310.jpg'],
          active: true,
          minQty: 2,
        },
        {
          sku: 'EPI-KIT-NR06',
          reference: 'VRT-6210',
          name: 'Kit EPI Operacional: Capacete Classe B + Óculos + Luva Anticorte',
          shortDescription: 'Conjunto certificado com CA válido para equipes de logística, obra e manutenção.',
          fullDescription:
            'Kit completo de proteção individual contendo capacete em polietileno de alta densidade com suspensão ajustável e jugular, óculos de proteção em policarbonato antirrisco incolor e par de luvas tricotadas em fibra anticorte nível 5 com banho nitrílico na palma.',
          categoryId: catMap['epi-seguranca'] ?? null,
          basePrice: '142.00',
          tablePrices: { padrao: 142.0, atacado: 130.64, distribuidor: 120.7 },
          unit: 'KIT',
          packInfo: 'Embalagem individual pronta para entrega',
          stockQty: 185,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_epi_protecao_1797545404859.jpg',
          galleryUrls: ['/src/assets/images/prod_epi_protecao_1797545404859.jpg'],
          active: true,
          minQty: 5,
        },
        {
          sku: 'ILU-HB-200W',
          reference: 'VRT-9200',
          name: 'Luminária High Bay LED Industrial UFO 200W IP65 5000K',
          shortDescription: 'Fluxo luminoso 30.000 lm, corpo em alumínio injetado, driver bivolt com proteção contra surtos.',
          fullDescription:
            'Luminária industrial de alta eficiência (150 lm/W) projetada para galpões logísticos, fábricas e áreas de pé-direito elevado entre 6 m e 14 m. Grau de proteção IP65 contra poeira e jatos de água, ângulo de abertura de 90° e vida útil nominal de 50.000 horas.',
          categoryId: catMap['iluminacao-led'] ?? null,
          basePrice: '398.00',
          tablePrices: { padrao: 398.0, atacado: 366.16, distribuidor: 338.3 },
          unit: 'UN',
          packInfo: 'Caixa individual com gancho de fixação',
          stockQty: 76,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_iluminacao_led_1797545405213.jpg',
          galleryUrls: ['/src/assets/images/prod_iluminacao_led_1797545405213.jpg'],
          active: true,
          minQty: 2,
        },
        {
          sku: 'EMB-STR-500',
          reference: 'VRT-4120',
          name: 'Bobina Filme Stretch Manual 500mm x 25 Micras (Cx c/ 4 Rolos)',
          shortDescription: 'Alta resistência à perfuração e estiramento para unitização segura de paletes.',
          fullDescription:
            'Filme stretch virgem de polietileno de baixa densidade linear (PEBDL) com alta transparência para leitura de códigos de barras e excelente poder de aderência. Caixa master com 4 bobinas de 3 kg cada.',
          categoryId: catMap['embalagens-logistica'] ?? null,
          basePrice: '219.90',
          tablePrices: { padrao: 219.9, atacado: 202.31, distribuidor: 186.92 },
          unit: 'CX 4RL',
          packInfo: 'Caixa fechada com 4 bobinas (12 kg)',
          stockQty: 94,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_embalagem_kraft_1797545404310.jpg',
          galleryUrls: ['/src/assets/images/prod_embalagem_kraft_1797545404310.jpg'],
          active: true,
          minQty: 1,
        },
        {
          sku: 'FER-IMP-12P',
          reference: 'VRT-8845',
          name: 'Chave de Impacto Pneumática 1/2" Torque 680 Nm',
          shortDescription: 'Mecanismo Twin Hammer para oficinas pesadas, manutenção de frotas e montagem estrutural.',
          fullDescription:
            'Corpo ergonômico em liga leve de alumínio com regulador de torque de 3 posições, exaustão de ar pelo cabo e engate rápido padrão 1/4 NPT. Ideal para operações contínuas de alto desempenho.',
          categoryId: catMap['ferramentas-profissionais'] ?? null,
          basePrice: '645.00',
          tablePrices: { padrao: 645.0, atacado: 593.4, distribuidor: 548.25 },
          unit: 'UN',
          packInfo: 'Caixa técnica com manual e óleo lubrificante',
          stockQty: 19,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_ferramenta_industrial_1797545403560.jpg',
          galleryUrls: ['/src/assets/images/prod_ferramenta_industrial_1797545403560.jpg'],
          active: true,
          minQty: 1,
        },
        {
          sku: 'EPI-LUV-NIT12',
          reference: 'VRT-6290',
          name: 'Pacote 12 Pares Luva Nitrílica Anticorte Nível 5 Tamanhos M/G',
          shortDescription: 'Alta destreza tátil com proteção contra agentes abrasivos e cortantes em chapas e vidros.',
          fullDescription:
            'Luva de segurança confeccionada em fios de polietileno de alto desempenho (HPPE) com revestimento em borracha nitrílica arenosa na palma e dedos para aderência firme em peças oleosas ou secas.',
          categoryId: catMap['epi-seguranca'] ?? null,
          basePrice: '264.00',
          tablePrices: { padrao: 264.0, atacado: 242.88, distribuidor: 224.4 },
          unit: 'PCT 12PR',
          packInfo: 'Pacote atacado com 12 pares',
          stockQty: 140,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_epi_protecao_1797545404859.jpg',
          galleryUrls: ['/src/assets/images/prod_epi_protecao_1797545404859.jpg'],
          active: true,
          minQty: 1,
        },
        {
          sku: 'ILU-REF-100W',
          reference: 'VRT-9110',
          name: 'Refletor LED Slim Industrial 100W IP66 Bivolt (Cx c/ 5 Un)',
          shortDescription: 'Caixa fechada para pátios de manobra, fachadas comerciais e docas de carga.',
          fullDescription:
            'Refletor LED SMD de alta performance com dissipador aletado em alumínio, vidro temperado selado IP66 e alça basculante reforçada. Excelente custo-benefício para contratos de manutenção predial.',
          categoryId: catMap['iluminacao-led'] ?? null,
          basePrice: '485.00',
          tablePrices: { padrao: 485.0, atacado: 446.2, distribuidor: 412.25 },
          unit: 'CX 5UN',
          packInfo: 'Caixa master com 5 refletores 100W',
          stockQty: 0,
          hasReliableStock: true,
          imageUrl: '/src/assets/images/prod_iluminacao_led_1797545405213.jpg',
          galleryUrls: ['/src/assets/images/prod_iluminacao_led_1797545405213.jpg'],
          active: true,
          minQty: 1,
        },
      ]);

      await db.insert(syncLogs).values({
        module: 'geral',
        direction: 'pull',
        status: 'warning',
        recordsProcessed: 8,
        message:
          'Catálogo base inicializado no PostgreSQL. Configure VHSYS_ACCESS_TOKEN e VHSYS_SECRET_ACCESS_TOKEN para sincronizar diretamente do ERP VHSYS.',
      });
    }

    seededOnce = true;
  } catch (err) {
    console.error('Error during initial seed:', err);
  }
}
