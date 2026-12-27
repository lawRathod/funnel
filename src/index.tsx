/* @refresh reload */
import { render } from 'solid-js/web'
import 'prats-ui'
import type {} from 'prats-ui/solid'
import 'prats-ui/fonts.css'
import 'prats-ui/styles.css'
import './index.css'
import App from './App.tsx'

const root = document.getElementById('root')

render(() => <App />, root!)
