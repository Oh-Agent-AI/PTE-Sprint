import { RecordingPlayer } from '../components/RecordingPlayer';
import { useEffect, useRef, useState } from 'react';
import { getMicStream, startRecording } from '../../audio/recorder';
import { speak, ttsAvailable, warmUpVoices } from '../../audio/tts';
import { asrAvailable } from '../../audio/asr';
import { asrStatus, asrUsable, isDesktop, prepareAsr, transcribeBlob, ASR_ERROR_ZH, type AsrStatus } from '../../audio/nativeAsr';
import { useApp } from '../../app/store';

export function DeviceCheck() {
  const app = useApp();
  const [playOk, setPlayOk] = useState<boolean | null>(null);
  const [mic, setMic] = useState<{ ok: boolean; label?: string; error?: string } | null>(null);
  const [level, setLevel] = useState(0);
  const [recUrl, setRecUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recHeard, setRecHeard] = useState<boolean | null>(null);
  const [recSpeech, setRecSpeech] = useState<boolean | null>(null);
  const urlRef = useRef<string | null>(null);
  const blobRef = useRef<Blob | null>(null);
  const [asr, setAsr] = useState<AsrStatus | null>(null);
  const [asrTest, setAsrTest] = useState<string | null>(null);
  const [asrBusy, setAsrBusy] = useState(false);

  useEffect(() => { void asrStatus().then(setAsr); }, []);
  const [preparing, setPreparing] = useState(false);
  const enableAsr = async () => {
    setPreparing(true);
    const r = await prepareAsr();
    setAsr(r.error ? { ...(await asrStatus()), error: r.error, reason: r.reason } : r);
    setPreparing(false);
  };
  const testAsr = async () => {
    if (!blobRef.current) return;
    setAsrBusy(true);
    const r = await transcribeBlob(blobRef.current);
    setAsrTest(r.ok ? (r.text ? `识别结果：“${r.text}”` : '没有识别出单词，请靠近麦克风再录一次。') : `识别失败：${ASR_ERROR_ZH[r.error] ?? r.error}${r.detail ? `（${r.detail}）` : ''}`);
    setAsrBusy(false);
  };

  useEffect(() => { void warmUpVoices(); return () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }; }, []);

  const testMic = async () => {
    try {
      const s = await getMicStream();
      setMic({ ok: true, label: s.getAudioTracks()[0]?.label || '默认麦克风' });
    } catch (e) {
      setMic({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const testRecord = async () => {
    setRecording(true); setRecHeard(null);
    const r = await startRecording({ maxMs: 6000, silenceStopMs: 60_000, onLevel: setLevel });
    const res = await r.done;
    setRecording(false); setLevel(0);
    if (res.blob) {
      blobRef.current = res.blob;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(res.blob);
      setRecUrl(urlRef.current);
      setRecSpeech(res.analysis?.onsetMs != null);
    } else {
      setMic({ ok: false, error: res.error ?? '录音失败' });
    }
  };

  const passed = playOk === true && mic?.ok && recHeard === true;
  const save = async () => {
    if (!app.profile) return;
    await app.saveProfile({ ...app.profile, deviceCheck: { passedAt: Date.now(), inputLabel: mic?.label ?? '', outputOk: true } });
    app.go({ name: 'today' });
  };

  return (
    <div className="main" style={{ maxWidth: 760 }}>
      <h1>设备检测</h1>
      <p className="muted">请戴上考试时使用的耳机与麦克风。设备检测未通过时，严格模式的测试不能开始。</p>
      <div className="card col section">
        <h2>1 · 耳机播放</h2>
        {!ttsAvailable() && <div className="notice bad">当前环境不支持语音合成，听力类题目无法播放。请更换浏览器或更新系统。</div>}
        <div className="row">
          <button onClick={() => speak('This is a headphone check. If you can hear this sentence clearly, select yes.')}>播放测试音</button>
          <span>能清楚听到吗？</span>
          <button className={playOk === true ? 'primary' : ''} onClick={() => setPlayOk(true)}>能</button>
          <button className={playOk === false ? 'danger' : ''} onClick={() => setPlayOk(false)}>不能</button>
        </div>
        {playOk === false && <div className="notice">请检查：系统输出设备是否为耳机、音量是否打开、耳机是否连接；然后再试一次。</div>}
      </div>
      <div className="card col section">
        <h2>2 · 麦克风权限</h2>
        <div className="row">
          <button onClick={testMic}>请求麦克风</button>
          {mic?.ok && <span className="badge ok">已授权：{mic.label}</span>}
        </div>
        {mic && !mic.ok && (
          <div className="notice bad">
            无法使用麦克风：{mic.error}
            <div className="small">修复：macOS「系统设置 → 隐私与安全性 → 麦克风」中允许 PTE Sprint（或当前浏览器）；Windows「设置 → 隐私 → 麦克风」。授权后重新点击。</div>
          </div>
        )}
      </div>
      <div className="card col section">
        <h2>3 · 录音与回放</h2>
        <p className="small muted">点击后读一句：“I am ready for my PTE practice test.”（录 6 秒）</p>
        <div className="row">
          <button disabled={!mic?.ok || recording} onClick={testRecord}>{recording ? '录音中…' : '开始测试录音'}</button>
          <div className="meter" style={{ width: 200 }}><span style={{ width: `${Math.min(100, level * 400)}%` }} /></div>
        </div>
        {recUrl && (
          <div className="col">
            <RecordingPlayer src={recUrl} />
            {recSpeech === false && <div className="notice">录音中没有检测到明显语音，请检查麦克风音量或靠近一些。</div>}
            <div className="row">
              <span>回放清晰吗？</span>
              <button className={recHeard === true ? 'primary' : ''} onClick={() => setRecHeard(true)}>清晰</button>
              <button className={recHeard === false ? 'danger' : ''} onClick={() => setRecHeard(false)}>不清晰</button>
            </div>
          </div>
        )}
      </div>
      <div className="card col section">
        <h2>4 · 语音识别（口语内容评分）</h2>
        {isDesktop() ? (
          <>
            <p className="small">使用 macOS 系统的<strong>离线</strong>英语语音识别，在本机把你的口语录音转成文字，用于对比原文、找出漏说的词。音频不会上传。</p>
            {!asr && <p className="small muted">检查中…</p>}
            {asr && asrUsable(asr) && <span className="badge ok">已启用 · 离线识别{asr.engine === 'speech-analyzer' ? '（SpeechAnalyzer）' : ''}</span>}
            {asr && !asrUsable(asr) && asr.engine === 'speech-analyzer' && asr.model !== 'unsupported' && (
              <div className="row">
                <button className="primary" disabled={preparing} onClick={enableAsr}>{preparing ? '正在下载英语离线识别模型…' : '下载并启用英语离线识别'}</button>
                <span className="small muted">由 macOS 下载，约数百 MB，只需一次</span>
              </div>
            )}
            {asr && asr.engine === 'sf-speech' && asr.authorization === 'notDetermined' && <div><button onClick={enableAsr}>启用语音识别</button></div>}
            {asr && asr.engine === 'sf-speech' && (asr.authorization === 'denied' || asr.authorization === 'restricted') && (
              <div className="notice">语音识别权限被拒绝。请在「系统设置 → 隐私与安全性 → 语音识别」中允许 PTE Sprint，然后重启应用。未启用时口语题需要手动自查。</div>
            )}
            {asr && asr.engine === 'sf-speech' && asr.authorization === 'authorized' && !asr.onDevice && (
              <div className="notice">本机没有英语离线识别模型。可在「系统设置 → 键盘 → 听写」中把语言设为 English (US) 并开启听写以下载模型。为保护隐私，本应用不会使用联网识别。</div>
            )}
            {asr && asr.model === 'unsupported' && <div className="notice">当前系统不支持英语离线识别。</div>}
            {asr?.error && <div className="notice bad">{ASR_ERROR_ZH[asr.error] ?? asr.error}{asr.reason ? `：${asr.reason}` : ''}</div>}
            {asr && asrUsable(asr) && (
              <div className="row">
                <button disabled={!recUrl || asrBusy} onClick={testAsr}>{asrBusy ? '识别中…' : '用上面的测试录音试一下'}</button>
                {asrTest && <span className="small">{asrTest}</span>}
              </div>
            )}
          </>
        ) : asrAvailable()
          ? <p className="small">当前浏览器支持实时语音转写，口语题会自动给出内容对齐（中等置信度）。</p>
          : <p className="small">当前环境不提供语音转写。口语题将给出流利度/时长等客观指标，内容维度需要回放录音后自查。桌面版支持 macOS 离线识别。</p>}
        <p className="small muted">语音识别是可选项，不影响设备检测是否通过。</p>
      </div>
      <div className="row">
        <button onClick={() => app.go({ name: 'today' })}>稍后再测</button>
        <button className="primary" disabled={!passed} onClick={save}>检测通过，保存</button>
      </div>
    </div>
  );
}
