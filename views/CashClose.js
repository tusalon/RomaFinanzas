// Cierre de caja: cuanto deberia haber en la gaveta, moneda por moneda, y si
// cuadra con lo que se cuenta. No se guarda en el servidor: es la cuenta del
// momento. El fondo y lo contado se recuerdan en este telefono por si se
// cierra la pantalla a medias.
function CashClose() {
    const { state } = useFinanceApp();
    const [dia, setDia] = React.useState(getTodayKey());
    const [notas, setNotas] = React.useState({});
    const [copiado, setCopiado] = React.useState('');
    const clave = `roma_finanzas_caja_${state.business?.id || ''}_${dia}`;

    React.useEffect(() => {
        try {
            setNotas(JSON.parse(window.localStorage.getItem(clave) || '{}'));
        } catch (error) {
            setNotas({});
        }
    }, [clave]);

    const anotar = (moneda, campo, valor) => {
        setNotas((actual) => {
            const siguiente = { ...actual, [moneda]: { ...(actual[moneda] || {}), [campo]: valor } };
            try { window.localStorage.setItem(clave, JSON.stringify(siguiente)); } catch (error) { /* sin almacenamiento: vale para esta pantalla */ }
            return siguiente;
        });
    };

    const cierre = React.useMemo(
        () => buildCierreDeCaja(state, dia),
        [state.incomeEntries, state.expenseEntries, state.config, dia]
    );
    const etiquetaDia = new Date(`${dia}T12:00:00`).toLocaleDateString('es-CU', { weekday: 'long', day: 'numeric', month: 'long' });

    const filas = cierre.monedas.map((row) => {
        const fondo = toNumber(notas[row.moneda]?.fondo);
        const contadoTexto = notas[row.moneda]?.contado;
        const debeHaber = fondo + row.enCaja;
        const contado = contadoTexto === undefined || contadoTexto === '' ? null : toNumber(contadoTexto);
        return { ...row, fondo, debeHaber, contado, diferencia: contado === null ? null : contado - debeHaber };
    });

    const textoDiferencia = (diferencia, moneda) => {
        if (diferencia === null) return '';
        if (Math.abs(diferencia) < 0.005) return 'cuadra';
        return diferencia < 0
            ? `faltan ${formatMoney(-diferencia, moneda)}`
            : `sobran ${formatMoney(diferencia, moneda)}`;
    };

    const copiarResumen = async () => {
        const lineas = [
            `Cierre de caja, ${etiquetaDia}`,
            ...filas.map((row) => {
                const partes = [`${row.moneda}: debe haber ${formatMoney(row.debeHaber, row.moneda)}`];
                if (row.contado !== null) partes.push(`conté ${formatMoney(row.contado, row.moneda)} (${textoDiferencia(row.diferencia, row.moneda)})`);
                if (row.transferencia > 0) partes.push(`transferencias ${formatMoney(row.transferencia, row.moneda)}`);
                if (row.propinas > 0) partes.push(`propinas ${formatMoney(row.propinas, row.moneda)}`);
                return partes.join(' · ');
            })
        ];
        try {
            await navigator.clipboard.writeText(lineas.join('\n'));
            setCopiado('Resumen copiado. Pégalo en WhatsApp.');
        } catch (error) {
            setCopiado('No se pudo copiar automáticamente.');
        }
    };

    return (
        <div className="p-4 space-y-4" data-name="cash-close" data-file="views/CashClose.js">
            <div className="card p-4">
                <label htmlFor="cierre-dia" className="block text-sm font-bold text-gray-800 mb-2">Día que cierras</label>
                <input
                    id="cierre-dia"
                    type="date"
                    className="input-field"
                    value={dia}
                    max={getTodayKey()}
                    onChange={(event) => setDia(event.target.value || getTodayKey())}
                />
                <p className="text-xs text-gray-500 mt-2 capitalize">{etiquetaDia}</p>
            </div>

            {filas.length === 0 && (
                <div className="card p-4 text-sm text-gray-600">No hay cobros ni gastos anotados este día.</div>
            )}

            {filas.map((row) => (
                <div key={row.moneda} className="card p-4 space-y-3">
                    <div className="flex items-baseline justify-between">
                        <h3 className="text-lg font-black text-gray-900">{row.moneda}</h3>
                        <p className="text-sm text-gray-500">en la gaveta</p>
                    </div>
                    <div className="space-y-1 text-sm text-gray-700">
                        <div className="flex justify-between"><span>Cobrado en efectivo</span><strong>+ {formatMoney(row.efectivo, row.moneda)}</strong></div>
                        <div className="flex justify-between"><span>Pagado este día</span><strong>- {formatMoney(row.salidas, row.moneda)}</strong></div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <label className="block">
                            <span className="label">Fondo con que abriste</span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input-field"
                                placeholder="0"
                                value={notas[row.moneda]?.fondo ?? ''}
                                onChange={(event) => anotar(row.moneda, 'fondo', event.target.value)}
                            />
                        </label>
                        <label className="block">
                            <span className="label">Lo que contaste</span>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="input-field font-bold"
                                placeholder="Cuenta la gaveta"
                                value={notas[row.moneda]?.contado ?? ''}
                                onChange={(event) => anotar(row.moneda, 'contado', event.target.value)}
                            />
                        </label>
                    </div>
                    <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                        <div className="flex justify-between items-baseline">
                            <span className="font-bold text-gray-900">Debe haber</span>
                            <strong className="text-xl font-black text-gray-900">{formatMoney(row.debeHaber, row.moneda)}</strong>
                        </div>
                        {row.diferencia !== null && (
                            <p className={`text-sm font-bold mt-1 ${Math.abs(row.diferencia) < 0.005 ? 'text-green-700' : row.diferencia < 0 ? 'text-red-700' : 'text-amber-700'}`}>
                                {Math.abs(row.diferencia) < 0.005 ? 'Cuadra.' : textoDiferencia(row.diferencia, row.moneda).replace(/^./, (letra) => letra.toUpperCase()) + '.'}
                            </p>
                        )}
                    </div>
                    {(row.transferencia > 0 || row.propinas > 0 || row.estimado > 0) && (
                        <div className="space-y-1 text-xs text-gray-500">
                            {row.transferencia > 0 && <p>Transferencias: {formatMoney(row.transferencia, row.moneda)}. No están en la gaveta.</p>}
                            {row.propinas > 0 && <p>Propinas: {formatMoney(row.propinas, row.moneda)}. Van aparte, son de quien atendió.</p>}
                            {row.estimado > 0 && <p>Incluye {formatMoney(row.estimado, row.moneda)} de citas sin cobro anotado (precio de lista).</p>}
                        </div>
                    )}
                </div>
            ))}

            {filas.length > 0 && (
                <button type="button" onClick={copiarResumen} className="btn-secondary w-full">
                    <div className="icon-copy text-sm"></div>
                    Copiar resumen
                </button>
            )}
            {copiado && <div className="bg-green-50 border border-green-100 text-green-700 rounded-xl p-3 text-sm">{copiado}</div>}

            <p className="text-xs text-gray-500">
                Las citas de la agenda cuentan como cobradas en efectivo. Lo pagado este día se cuenta como salido de la gaveta.
            </p>
        </div>
    );
}
