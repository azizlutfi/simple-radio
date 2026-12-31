FROM golang:1.27.5-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY main.go ./
COPY app ./app
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/simple-radio .

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=build /out/simple-radio ./simple-radio
COPY app/files ./app/files
EXPOSE 8448
ENTRYPOINT ["/app/simple-radio"]
