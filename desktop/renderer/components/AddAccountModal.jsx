import React, { useEffect, useRef, useState } from 'react';
import { Loader2, UserPlus, CheckCircle2, LogIn, ShieldCheck } from 'lucide-react';

/**
 * Модальное окно добавления аккаунта (CLI OAuth + переход в системный браузер)
 *
 * Пользователь нажимает «Начать», и инструмент:
 *   1. вызывает CLI OAuth init, получает ссылку авторизации и открывает её в системном браузере
 *   2. пользователь входит в аккаунт Z.ai в своём браузере (не нужно возвращаться в инструмент)
 *   3. инструмент в фоне опрашивает poll и в момент успеха пишет на диск + делает снимок
 *   4. окно показывает «✓ Добавлено» и закрывается само
 *
 * По сравнению со старой схемой инкогнито-браузера:
 *   - убрана зависимость от Chromium 170 МБ
 *   - JWT из CLI OAuth уже содержит права на биллинг — квоту можно запрашивать сразу после входа
 *   - собственный браузер пользователя «дружелюбнее» для антифрода
 *
 * Весь процесс получает поэтапные колбэки из главного процесса через onFlowEvent.
 */
export default function AddAccountModal({ onClose, onDone, showToast }) {
  // phase: opening | waiting | exchanging | saved | error
  const [phase, setPhase] = useState('opening');
  const [progressMsg, setProgressMsg] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  // Локальный busy: блокирует только кнопки в окне, не трогает тулбар (глобальный busy заблокировал бы всё)
  const [busy, setBusy] = useState(true);
  const unsubFlowRef = useRef(null);

  const cleanup = () => {
    if (unsubFlowRef.current) { unsubFlowRef.current(); unsubFlowRef.current = null; }
  };
  // Подстраховка при размонтировании: отписываемся от событий + просим главный процесс остановить опрос
  useEffect(() => {
    return () => {
      cleanup();
      try { window.api.oauthCancel(); } catch (_) {}
    };
  }, []);

  // Точка входа: запускаем процесс CLI OAuth
  useEffect(() => {
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async () => {
    setError('');
    setBusy(true);
    setPhase('opening');
    setProgressMsg('Открываю системный браузер...');

    // Сначала подписываемся на события, чтобы не пропустить ранние
    unsubFlowRef.current = window.api.onFlowEvent((event) => handleFlowEvent(event));

    const r = await window.api.oauthStart({});
    if (!r.ok) {
      if (unsubFlowRef.current) { unsubFlowRef.current(); unsubFlowRef.current = null; }
      fail(r.error);
      return;
    }
    // После возврата oauthStart процесс идёт в фоне (открытие браузера + опрос); далее двигается через onFlowEvent
  };

  // Обработка событий процесса
  const handleFlowEvent = (event) => {
    switch (event.type) {
      case 'browser-open':
        setPhase('opening');
        setProgressMsg(event.message || 'Открываю системный браузер');
        break;
      case 'waiting-login':
        setPhase('waiting');
        setProgressMsg(event.message || 'Ожидание входа');
        break;
      case 'exchanging':
        setPhase('exchanging');
        setProgressMsg(event.message || 'Сохраняю аккаунт...');
        if (event.email) setEmail(event.email);
        break;
      case 'saved':
        setPhase('saved');
        setBusy(false);
        cleanup();
        if (event.email) setEmail(event.email);
        if (event.skipped) {
          showToast('info', 'Этот аккаунт уже существует (' + (event.account?.label || 'уже добавлен') + ')');
        } else {
          showToast('success', `Аккаунт добавлен: ${event.account?.label || event.email || 'новый аккаунт'}`);
        }
        // Передаём id нового аккаунта в onDone: App обновит квоту только этого аккаунта (без полной перезагрузки)
        setTimeout(() => onDone(event.account?.id), 800);
        break;
      case 'error':
        setBusy(false);
        cleanup();
        setError(event.message || 'Ошибка процесса');
        setPhase('error');
        break;
      default:
        break;
    }
  };

  const fail = (msg) => {
    setError(msg || 'Операция не удалась');
    setBusy(false);
    setPhase('error');
  };

  const retry = () => {
    cleanup();
    setError('');
    start();
  };

  // При закрытии отменяем процесс (останавливаем опрос; системный браузер пользователь закрывает сам)
  const handleClose = () => {
    if (phase === 'exchanging' || phase === 'saved') return;
    cleanup();
    window.api.oauthCancel();
    onClose();
  };

  const phaseLabel = {
    opening: 'Открытие страницы входа',
    waiting: 'Ожидание входа',
    exchanging: 'Сохранение',
    saved: 'Готово',
    error: 'Ошибка',
  }[phase] || '';

  return (
    <div className="modal-overlay" onClick={phase === 'exchanging' || phase === 'saved' ? undefined : handleClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h2>
          <UserPlus size={18} />
          Добавить аккаунт
          {phaseLabel && <span className="phase-tag">{phaseLabel}</span>}
        </h2>

        {/* opening — общий индикатор загрузки */}
        {phase === 'opening' && (
          <div className="oauth-panel">
            <div className="install-box">
              <Loader2 size={28} className="spin" />
              <strong>{progressMsg || 'Подготовка...'}</strong>
              <span className="progress-hint">Сейчас откроется системный браузер для входа</span>
            </div>
          </div>
        )}

        {/* Ожидание входа пользователя */}
        {phase === 'waiting' && (
          <div className="oauth-panel">
            <div className="waiting-box">
              <LogIn size={34} />
              <strong>Выполните вход в окне системного браузера</strong>
              <span>Инструмент сам отследит вход и автоматически завершит добавление</span>
              <span className="progress-hint">Поддерживается вход по логину-паролю / номеру телефона (после входа ничего нажимать не нужно)</span>
              <Loader2 size={20} className="spin" />
            </div>
          </div>
        )}

        {/* Сохранение аккаунта */}
        {phase === 'exchanging' && (
          <div className="oauth-panel">
            <div className="install-box">
              <ShieldCheck size={28} color="#22c55e" />
              <strong>Вход выполнен, сохраняю аккаунт...</strong>
              <Loader2 size={20} className="spin" />
              <span className="progress-hint">Всё автоматически, подождите немного</span>
            </div>
          </div>
        )}

        {/* Успех */}
        {phase === 'saved' && (
          <div className="oauth-panel">
            <div className="logged-in-box">
              <CheckCircle2 size={32} color="#22c55e" />
              <strong>Аккаунт успешно добавлен</strong>
              {email && <span className="login-email">{email}</span>}
            </div>
          </div>
        )}

        {/* Ошибка */}
        {phase === 'error' && (
          <div className="oauth-panel">
            <div className="oauth-error">
              <strong>Ошибка:</strong>{error}
            </div>
          </div>
        )}

        {/* Нижние действия */}
        <div className="modal-actions">
          <button className="btn" onClick={handleClose} disabled={busy}>
            {phase === 'saved' || phase === 'error' ? 'Закрыть' : 'Отмена'}
          </button>
          {phase === 'error' && (
            <button className="btn btn-primary" onClick={retry} disabled={busy}>
              Повторить
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
