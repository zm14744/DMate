(function (root) {
    "use strict";

    // The server and browser consume the same ordered rules. No request or
    // model call is needed to distinguish a new exercise from a follow-up.
    function createClassifier(rules = {}) {
        const patterns = key => (rules[key] || []).map(pattern => new RegExp(pattern, "u"));
        const replacements = (rules.normalization?.replacements || []).map(item => ({
            pattern: new RegExp(item.pattern, "gu"), replacement: item.replacement
        }));
        const aliases = Object.entries(rules.normalization?.aliases || {})
            .sort((left, right) => right[0].length - left[0].length);
        const ignored = (rules.ignored_spans || []).map(pattern => new RegExp(pattern, "gu"));
        const separator = new RegExp(rules.clause_separator || "[\\n,;.!?]+", "u");
        const reject = patterns("reject");
        const wholeReject = patterns("whole_reject");
        const negative = patterns("negative");
        const positive = patterns("positive");
        const implicit = patterns("implicit");
        const priorReferences = (rules.prior_context_reference || []).map(pattern => new RegExp(pattern, "iu"));
        const graphDefinitions = (rules.self_contained_graph_definition || []).map(pattern => new RegExp(pattern, "iu"));
        const persistentContext = (rules.persistent_context || []).map(pattern => new RegExp(pattern, "iu"));
        const contextCorrections = (rules.context_correction || []).map(pattern => new RegExp(pattern, "iu"));
        const maxLength = Number(rules.max_length || 20000);
        const matches = (list, text) => list.some(pattern => pattern.test(text));

        function normalize(text) {
            let value = String(text ?? "").normalize("NFKC").toLowerCase();
            for (const item of replacements) value = value.replace(item.pattern, item.replacement);
            for (const [before, after] of aliases) value = value.split(before).join(after);
            return value.trim();
        }

        function classify(text) {
            let value = String(text ?? "").normalize("NFKC").toLowerCase().trim();
            let result = {is_exercise:false, explicit:false, blocked:false};
            let blocked = false;
            if (!value || Array.from(value).length > maxLength) return result;
            value = normalize(value);
            for (const pattern of ignored) {
                const cleaned = value.replace(pattern, "");
                if (cleaned !== value) blocked = true;
                value = cleaned;
            }
            if (matches(wholeReject, value)) return {is_exercise:false, explicit:false, blocked:true};
            for (const part of value.split(separator)) {
                const clause = part.trim();
                if (!clause) continue;
                if (matches(reject, clause)) { blocked = true; continue; }
                if (matches(negative, clause)) {
                    result = {is_exercise:false, explicit:false};
                    blocked = true;
                }
                else if (matches(positive, clause)) result = {is_exercise:true, explicit:true};
                else if (matches(implicit, clause)) result = {is_exercise:true, explicit:false};
            }
            return {...result, blocked:!result.is_exercise && blocked};
        }

        function maskNonLiveContext(text) {
            return String(text ?? "").normalize("NFKC")
                .replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|~~~[\s\S]*?~~~/g, "")
                .replace(/\x60[^\x60\n]*\x60|"[^"\n]*"|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’/g, "");
        }

        function isPersistentContext(text) {
            return matches(persistentContext, maskNonLiveContext(text));
        }

        function isContextCorrection(text) {
            return matches(contextCorrections, maskNonLiveContext(text));
        }

        function referencesPriorMaterial(text) {
            const value = String(text ?? "").normalize("NFKC").trim();
            return !matches(graphDefinitions, value) && matches(priorReferences, value);
        }

        return {classify, normalize, referencesPriorMaterial, isPersistentContext, isContextCorrection};
    }

    const source = root.document?.getElementById("exerciseIntentRules");
    let rules = {};
    if (source) {
        try { rules = JSON.parse(source.textContent); }
        catch (error) { root.console?.warn("出题识别规则加载失败：", error); }
    }
    root.DMateExerciseIntent = {...createClassifier(rules), createClassifier};
})(typeof window !== "undefined" ? window : globalThis);
