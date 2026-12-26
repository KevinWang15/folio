import { useId } from 'react'
import { Icon } from '../ui/index.ts'

/*!
 * Provider icon paths from @ant-design/icons-svg 4.6.0
 * https://github.com/ant-design/ant-design-icons
 * MIT LICENSE
 *
 * Copyright (c) 2018-present Ant UED, https://xtech.antfin.com/
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * "Software"), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 * LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
 * WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const paths = {
  compatible: 'M482.88 128c-84.35 0-156.58 52.8-185.68 126.98-60.89 8.13-115.3 43.63-146.6 97.84-42.16 73-32.55 161.88 17.14 224.16-23.38 56.75-19.85 121.6 11.42 175.78 42.18 73.02 124.1 109.15 202.94 97.23C419.58 898.63 477.51 928 540.12 928c84.35 0 156.58-52.8 185.68-126.98 60.89-8.13 115.3-43.62 146.6-97.84 42.16-73 32.55-161.88-17.14-224.16 23.38-56.75 19.85-121.6-11.42-175.78-42.18-73.02-124.1-109.15-202.94-97.23C603.42 157.38 545.49 128 482.88 128m0 61.54c35.6 0 68.97 13.99 94.22 37.74-1.93 1.03-3.92 1.84-5.83 2.94l-136.68 78.91a46.11 46.11 0 00-23.09 39.78l-.84 183.6-65.72-38.34V327.4c0-76 61.9-137.86 137.94-137.86m197.7 75.9c44.19 3.14 86.16 27.44 109.92 68.57 17.8 30.8 22.38 66.7 14.43 100.42-1.88-1.17-3.6-2.49-5.53-3.6l-136.73-78.91a46.23 46.23 0 00-46-.06l-159.47 91.1.36-76.02 144.5-83.41a137.19 137.19 0 0178.53-18.09m-396.92 55.4c-.07 2.2-.3 4.35-.3 6.56v157.75a46.19 46.19 0 0022.91 39.9l158.68 92.5-66.02 37.67-144.55-83.35c-65.86-38-88.47-122.53-50.45-188.34 17.78-30.78 46.55-52.69 79.73-62.68m340.4 79.93l144.54 83.35c65.86 38 88.47 122.53 50.45 188.34-17.78 30.78-46.55 52.69-79.73 62.68.07-2.19.3-4.34.3-6.55V570.85a46.19 46.19 0 00-22.9-39.9l-158.69-92.5zM511.8 464.84l54.54 31.79-.3 63.22-54.84 31.31-54.54-31.85.3-63.16zm100.54 58.65l65.72 38.35V728.6c0 76-61.9 137.86-137.94 137.86-35.6 0-68.97-13.99-94.22-37.74 1.93-1.03 3.92-1.84 5.83-2.94l136.68-78.9a46.11 46.11 0 0023.09-39.8zm-46.54 89.55l-.36 76.02-144.5 83.41c-65.85 38-150.42 15.34-188.44-50.48-17.8-30.8-22.38-66.7-14.43-100.42 1.88 1.17 3.6 2.5 5.53 3.6l136.74 78.91a46.23 46.23 0 0046 .06z',
  anthropic: 'M240 659.67l176.12-98.82 2.95-8.62-2.95-4.76h-8.61l-29.47-1.81-100.64-2.72-87.26-3.63-84.55-4.53-21.3-4.54-19.95-26.29 2.04-13.14 17.9-12.02 25.62 2.27 56.67 3.85 85 5.9 61.64 3.62 91.35 9.52h14.51l2.04-5.89-4.99-3.63-3.85-3.62-87.94-59.61-95.2-63.02-49.87-36.26-26.97-18.37-13.6-17.22-5.9-37.63 24.49-26.97 32.86 2.27 8.39 2.26 33.32 25.61 71.17 55.09 92.93 68.45 13.6 11.33 5.44-3.85.68-2.72-6.12-10.2L359 288.62l-53.94-92.93-24.03-38.53-6.34-23.12c-2.27-9.52-3.86-17.45-3.86-27.2l27.88-37.86L314.12 64l37.17 4.99 15.65 13.6 23.11 52.81 37.4 83.19 58.03 113.1 17 33.55 9.07 31.05 3.4 9.52h5.9v-5.44l4.75-63.7 8.84-78.2 8.61-100.63L546 129.5l14.05-34 27.88-18.36 21.76 10.42 17.9 25.61-2.48 16.55-10.66 69.13-20.85 108.35-13.6 72.53h7.93l9.07-9.07 36.72-48.73 61.65-77.06 27.2-30.6 31.73-33.77 20.4-16.1h38.54l28.33 42.16-12.7 43.52-39.66 50.32-32.87 42.61-47.14 63.47-29.47 50.77 2.72 4.08 7.03-.68L796 438l57.57-10.43 68.68-11.79 31.05 14.5 3.4 14.74-12.24 30.15-73.43 18.13-86.14 17.23-128.29 30.37-1.59 1.13 1.82 2.27 57.8 5.44 24.7 1.36h60.52l112.66 8.39 29.46 19.49 17.68 23.8-2.95 18.13-45.33 23.12-61.2-14.5-142.8-34-48.95-12.25h-6.8v4.08l40.8 39.9 74.8 67.54 93.6 87.04 4.77 21.54-12.02 17-12.7-1.82-82.27-61.88-31.73-27.88-71.86-60.52h-4.76v6.35l16.55 24.25 87.5 131.47 4.53 40.34-6.35 13.15-22.66 7.93-24.94-4.53-51.22-71.85-52.82-80.92-42.6-72.53-5.22 2.95-25.17 270.86-11.78 13.82-27.2 10.43-22.67-17.23-12-27.88 12-55.07 14.51-71.86 11.79-57.12 10.65-70.94 6.35-23.58-.46-1.58-5.21.68-53.5 73.44-81.36 109.93-64.38 68.9-15.4 6.13-26.75-13.83 2.49-24.71 14.96-21.99 89.08-113.33 53.71-70.26 34.69-40.57-.23-5.9h-2.04L218.47 756.91l-42.16 5.44-18.13-17 2.27-27.88 8.61-9.07 71.17-48.96z',
  google: 'M476.16 785.28Q512 867.04 512 960q0-92.96 34.72-174.72 35.84-81.76 96.32-142.24t142.24-95.2Q867.04 512 960 512q-92.96 0-174.72-34.72a459.2 459.2 0 01-142.24-96.32 459.2 459.2 0 01-96.32-142.24Q512 156.96 512 64q0 92.96-35.84 174.72-34.72 81.76-95.2 142.24a459.2 459.2 0 01-142.24 96.32Q156.96 512 64 512q92.96 0 174.72 35.84 81.76 34.72 142.24 95.2t95.2 142.24',
}

export function ProviderMark({ provider }: { provider: string }) {
  const gradient = useId()
  if (provider !== 'compatible' && provider !== 'anthropic' && provider !== 'google') {
    return <Icon name="org" size={24} className="fl-ai-provider-icon" />
  }
  return (
    <svg
      className="fl-ai-provider-icon"
      data-provider={provider}
      viewBox={provider === 'compatible' ? '120 120 784 784' : '64 64 896 896'}
      aria-hidden="true"
      fill={provider === 'google' ? `url(#${gradient})` : 'currentColor'}
      fillRule="evenodd"
    >
      {provider === 'google' && (
        <linearGradient id={gradient} x1="0%" y1="90%" x2="85%" y2="5%">
          <stop stopColor="#ea526a" />
          <stop offset=".35" stopColor="#a675ef" />
          <stop offset=".65" stopColor="#5285ff" />
          <stop offset="1" stopColor="#55c6ff" />
        </linearGradient>
      )}
      <path d={paths[provider]} />
    </svg>
  )
}
