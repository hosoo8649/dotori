<img src="public/app.svg" width="96" alt="">

# 도토리 (Dotori)

Windows 11용 압축 프로그램입니다. PC에 설치된 7-Zip을 엔진으로 쓰고, 화면은 shadcn/ui로 새로 만들었습니다.

![압축 파일 안을 보는 화면](docs/main-light.png)

| 압축하기 | 압축 풀기 |
|---|---|
| ![압축하기](docs/compress.png) | ![압축 풀기](docs/extract.png) |

| 어두운 화면 | 하위 폴더까지 찾기 |
|---|---|
| ![어두운 화면](docs/main-dark.png) | ![찾기](docs/search-dark.png) |

## 할 수 있는 일

- ZIP, 7Z, TAR 등으로 압축하고, 7-Zip이 지원하는 형식을 풀기
- 압축을 풀지 않고 파일 열기, 추가, 삭제, 이름 바꾸기
- 압축 파일 안을 하위 폴더까지 한 번에 찾기
- 암호(AES-256), 파일 이름 암호화, 분할 압축
- 압축 파일 검사와 해시 계산·비교
- 파일이 수만 개인 압축 파일도 끊김 없이 보기
- 밝은 화면과 어두운 화면, 키보드 단축키

암호는 7-Zip에 표준 입력으로만 전달하고, 명령줄이나 파일에 남기지 않습니다.

## 설치

[7-Zip](https://www.7-zip.org/)과 [Node.js](https://nodejs.org/)가 필요합니다.

```powershell
npm install
npm run package
powershell -ExecutionPolicy RemoteSigned -File installer\install.ps1
```

현재 사용자에게만 설치되고 관리자 권한은 필요 없습니다. 설치한 뒤 **설정 → 앱 → 기본 앱 → 도토리**에서 `.zip`을 연결하세요. 제거는 **설정 → 앱 → 설치된 앱**에서 합니다.

## 개발

```powershell
npm run build
npm start
npm test
```

| 위치 | 내용 |
|---|---|
| `electron/engine.cjs` | 7-Zip 명령줄을 실행하고 결과를 읽는 부분 |
| `electron/main.cjs` | 창과 파일 작업 |
| `src/` | 화면 (React, Tailwind CSS, shadcn/ui) |
| `installer/` | 설치와 제거 |
| `tests/` | 엔진 테스트와 실제 창 테스트 |

## 알림

이 프로젝트는 7-Zip의 공식 앱이 아니며 7-Zip과 관련이 없습니다. 7-Zip은 포함하지 않고, 따로 설치된 것을 실행합니다.

코드는 [MIT 라이선스](LICENSE)입니다.
