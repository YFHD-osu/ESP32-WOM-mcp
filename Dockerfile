# 使用 Node.js 22 LTS 輕量版映像檔
FROM node:22-alpine

# 設定容器內的工作目錄
WORKDIR /app

# 優先複製依賴清單以善用 Docker 建置快取（Layer Cache）
COPY package.json package-lock.json ./

# 僅安裝正式環境所需的套件（若專案有 devDependencies 則可改為 npm ci）
RUN npm ci --omit=dev

# 複製程式碼檔案
COPY src/ ./src/

# 預設啟動指令（請依 package.json 中的 scripts 或實際進入點調整）
CMD ["node", "src/index.js"]
