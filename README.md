# UGMON — Gerador Automatizado de Relatórios UGM (DF Legal)

Aplicação cartográfica em **React + TypeScript + ArcGIS Maps SDK for JavaScript (`@arcgis/core`)** pré-configurada para o Portal ArcGIS Enterprise da DF Legal (`https://monitora.dflegal.df.gov.br/portal`) e o WebMap oficial de Análise de Interferência (`81e8e5a3091d43d5a39e1b75766da974`).

## Recursos Principais
- **Renderização nativa do WebMap da DF Legal**: autenticação OAuth2 institucional (mesmo fluxo do `advanced_lotes_dflegal`), exibindo as camadas operacionais com a simbologia oficial do Portal.
- **Múltiplas entradas de geometria**: desenho em tela via `SketchViewModel` (Polígono, Retângulo, Ponto), upload múltiplo de **KML, KMZ, GeoJSON e Shapefile (.zip)**, e entrada de coordenadas em **WGS84 (Lat/Lon)** ou **UTM 23S (SIRGAS 2000)**.
- **Processamento em lote com numeração sequencial**: múltiplos arquivos ou múltiplas feições geram uma fila independente com numeração UGM automática (ex.: `167/2026`, `168/2026`...).
- **Triagem seletiva de interferências**: consulta espacial (`intersects`) em todas as camadas do WebMap agrupadas em **Fundiária, Urbanística, Ambiental e Outras**, permitindo desmarcar camadas irrelevantes antes de gerar o relatório.
- **Captura automática dos mapas oficiais**: usa `view.takeScreenshot()` alternando a visibilidade de cada camada selecionada automaticamente (sem prints manuais) e também suporta o `DF_Legal_Printer_Service_V5`.
- **Histórico de Ocupação**: upload/arraste de prints do Google Earth Pro por ano, tabela editável e gráfico anual integrado.
- **Exportação**: Word (`.docx` nativo), `.pdf`, `.png` e **Lote `.zip`** com todos os `.docx` da fila.

## Como publicar no GitHub Pages
1. Crie um repositório no seu GitHub (ex.: `ugm-relatorio-dflegal`).
2. Extraia este ZIP e envie para a branch `main`.
3. Acesse **Settings > Pages** e selecione **GitHub Actions** como fonte.
4. No Portal da DF Legal (`monitora.dflegal.df.gov.br/portal`), confirme que a URL do seu GitHub Pages está autorizada nas *Redirect URIs* do aplicativo OAuth (`jfk16YwsZbW4Cp98`).

## Executar localmente
```bash
npm install
npm run dev
```
