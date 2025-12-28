import { useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import { useTheme } from '@/contexts/ThemeContext';

export type CodeLanguage = 'markdown' | 'typescript' | 'json';

export function CodeEditor({
	value,
	onChange,
	language,
	height = '320px',
}: {
	value: string;
	onChange: (value: string) => void;
	language: CodeLanguage;
	height?: string;
}) {
	const { resolvedTheme } = useTheme();
	const extensions = useMemo(() => {
		switch (language) {
			case 'markdown':
				return [markdown()];
			case 'json':
				return [json()];
			case 'typescript':
			default:
				return [javascript({ typescript: true })];
		}
	}, [language]);

	return (
		<CodeMirror
			value={value}
			height={height}
			extensions={extensions}
			theme={resolvedTheme === 'dark' ? oneDark : 'light'}
			onChange={(next) => onChange(next)}
			basicSetup={{
				lineNumbers: true,
				highlightActiveLine: true,
				foldGutter: true,
			}}
		/>
	);
}
