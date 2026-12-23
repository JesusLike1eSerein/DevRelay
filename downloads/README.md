# DevRelay CLI

需要标准 Node.js 22.12 或更高版本、npm 和 Git。项目版本为 0.6.0-rc.7。

## 从 GitHub 安装

~~~sh
npm install -g "git+https://github.com/JesusLike1eSerein/DevRelay.git#main"
devrelay --version
~~~

若需可复现安装，请将 #main 换成确认过的提交 SHA。

## 从本地包安装

下载 [CLI 安装包](devrelay-mcp-0.6.0-rc.7.tgz) 和 [SHA-256 校验文件](devrelay-mcp-0.6.0-rc.7.tgz.sha256)，在下载目录核对指纹后运行以下命令。npm 仍需能访问依赖包或本地缓存。

~~~sh
npm install -g ./devrelay-mcp-0.6.0-rc.7.tgz
devrelay --help
~~~

详见[安装与使用说明](<../docs/DevRelay 安装与使用说明.md>)。
