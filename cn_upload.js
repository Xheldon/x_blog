const fs = require('fs');
const path = require('path');
const COS = require('cos-nodejs-sdk-v5');
const tencentcloud = require('tencentcloud-sdk-nodejs');

function expandCdnUrls(fileList) {
    const urlSet = new Set();
    for (const raw of fileList) {
        const clean = String(raw || '').replace(/^\/+/, '');
        if (!clean) continue;
        urlSet.add(`https://www.xheldon.cn/${clean}`);
        if (clean === 'index.html') {
            urlSet.add('https://www.xheldon.cn/');
        } else if (/\/index\.html$/.test(clean)) {
            urlSet.add(`https://www.xheldon.cn/${clean.replace(/index\.html$/, '')}`);
        }
    }
    return Array.from(urlSet);
}

function collectIndexFiles(dir, prefix, out) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.name === 'node_modules') continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectIndexFiles(full, rel, out);
        } else if (entry.name === 'index.html') {
            out.push(rel);
        }
    }
    return out;
}

module.exports = async ({ github, context, core }) => {
    const { COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, COS_REGION } =
        process.env;
    const cos = new COS({
        SecretId: COS_SECRET_ID,
        SecretKey: COS_SECRET_KEY,
    });

    // Note: 如果 commit msg 中含有特定信息则不再继续
    if (context.payload.head_commit.message.startsWith('NO')) {
        console.log('本次任务终止');
        return;
    }
    const base = context.payload.before;
    const head = context.payload.after;

    const response = await github.rest.repos.compareCommitsWithBasehead({
        basehead: `${base}...${head}`,
        owner: context.repo.owner,
        repo: context.repo.repo,
    });
    if (response.status !== 200) {
        core.setFailed(
            `The GitHub API for comparing the base and head commits for this ${context.eventName} event returned ${response.status}, expected 200.`
        );
        return;
    }
    if (response.data.status !== 'ahead') {
        core.setFailed('head commit 的 id 落后于 base commit，搞错了吧？');
        return;
    }
    const files = response.data.files || [];
    const addAndModifyList = [];
    const removedList = [];
    const renamedList = [];
    for (const file of files) {
        const filename = file.filename;
        switch (file.status) {
            case 'added':
            case 'modified':
                addAndModifyList.push(filename);
                break;
            case 'removed':
                removedList.push(filename);
                break;
            case 'renamed':
                addAndModifyList.push(filename);
                removedList.push(file.previous_filename);
                renamedList.push({
                    before: file.previous_filename,
                    after: filename,
                });
                break;
            default:
                console.log(`特殊文件状态:${file.status}:`, file);
                break;
        }
    }
    if (addAndModifyList.length) {
        console.log('添加或修改的文件列表:', addAndModifyList);
    }
    if (removedList.length) {
        console.log('移除的文件列表:', removedList);
    }
    if (renamedList.length) {
        console.log('重命名的文件有:', renamedList);
    }
    console.log('--------------------------------------------');

    const addFiles = addAndModifyList.map((fileName) => ({
        Bucket: COS_BUCKET,
        Region: COS_REGION,
        Key: fileName,
        FilePath: fileName,
    }));
    const removedFiles = removedList.map((fileName) => {
        console.log('即将删除文件:', fileName);
        return { Key: fileName };
    });

    // 1. 执行上传
    if (addFiles.length) {
        await new Promise((resolve) => {
            cos.uploadFiles(
                {
                    files: addFiles,
                    SliceSize: 1024 * 1024 * 10,
                    onProgress: function (info) {
                        const percent = parseInt(info.percent * 10000, 10) / 100;
                        const speed =
                            parseInt((info.speed / 1024 / 1024) * 100, 10) / 100;
                        console.log('进度:' + percent + '%; 速度：' + speed + 'Mb/s;');
                    },
                    onFileFinish: function (err, data, options) {
                        console.log(
                            options.Key +
                                '上传' +
                                (err ? '失败:' + err.statusCode + err : '完成')
                        );
                        console.log('--------------------------------------------');
                    },
                },
                function (err, data) {
                    if (err) {
                        console.log(`批量上传错误码: ${err.statusCode}, ${err}`);
                    } else {
                        console.log('批量上传完成:', data.options, data.data);
                    }
                    resolve();
                }
            );
        });
    } else {
        console.log('本次没有需要上传的文件');
    }

    // 2. 执行删除
    if (removedFiles.length) {
        await new Promise((resolve) => {
            cos.deleteMultipleObject(
                {
                    Bucket: COS_BUCKET,
                    Region: COS_REGION,
                    Objects: removedFiles,
                },
                function (err, data) {
                    if (err) {
                        console.log('删除过程出现错误:', err);
                    } else {
                        console.log('删除结果:', data);
                    }
                    resolve();
                }
            );
        });
    } else {
        console.log('本次没有需要删除的文件');
    }

    // 3. 刷新腾讯云 CDN（同时覆盖新增/修改文件、已删除文件，以及 */index.html 对应的目录尾斜杠 URL）
    const purgeTargets = addAndModifyList.concat(removedList);
    if (addAndModifyList.indexOf('cn_upload.js') !== -1) {
        // 当上传脚本自身升级时，顺带补偿刷新历史遗留的目录尾斜杠 URL 与已移除的 ads.txt
        collectIndexFiles(process.cwd(), '', purgeTargets);
        if (!fs.existsSync(path.join(process.cwd(), 'ads.txt'))) {
            purgeTargets.push('ads.txt');
        }
    }
    const refreshList = expandCdnUrls(purgeTargets);
    if (refreshList.length) {
        console.log('----------------同步完成，开始刷新 cdn url------------');
        const CdnClient = tencentcloud.cdn.v20180606.Client;
        const client = new CdnClient({
            credential: {
                secretId: COS_SECRET_ID,
                secretKey: COS_SECRET_KEY,
            },
            region: '',
            profile: {
                httpProfile: {
                    endpoint: 'cdn.tencentcloudapi.com',
                },
            },
        });
        console.log('CDN 刷新文件列表:', refreshList);
        try {
            const data = await client.PurgeUrlsCache({ Urls: refreshList });
            console.log('刷新成功:', data);
        } catch (err) {
            console.error('刷新失败:', err);
        }
    } else {
        console.log('本次无需 CDN 刷新');
    }
};
